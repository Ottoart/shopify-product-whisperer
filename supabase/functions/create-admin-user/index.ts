import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { validateAdminAuth } from "../_shared/admin-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return Response.json({ success: false, error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
  }

  try {
    const auth = await validateAdminAuth(req.headers.get("Authorization"), ["master_admin"]);
    if (auth.error) {
      return Response.json(
        { success: false, error: auth.error },
        { status: auth.status, headers: { ...corsHeaders, "Cache-Control": "no-store" } },
      );
    }
    const { user, supabase: supabaseAdmin } = auth;

    // Parse request body
    const { email, password, role, displayName, permissions } = await req.json();

    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password || !role) {
      throw new Error("Missing required fields: email, password, role");
    }

    // Validate role
    const validRoles = ['admin', 'manager'];
    if (!validRoles.includes(role)) {
      throw new Error("Invalid role. Must be 'admin' or 'manager'");
    }

    // Check if user already exists
    const { data: existingUsers, error: checkError } = await supabaseAdmin.auth.admin.listUsers();
    
    if (checkError) {
      throw checkError;
    }

    const existingUser = existingUsers.users.find(u => u.email === email);
    if (existingUser) {
      throw new Error("User with this email already exists");
    }

    // Create the admin user
    const { data: authData, error: authCreateError } = await supabaseAdmin.auth.admin.createUser({
      email: email,
      password: password,
      email_confirm: true,
      user_metadata: {
        display_name: displayName || email.split('@')[0],
        role: role
      }
    });

    if (authCreateError) {
      console.error("Error creating admin user:", authCreateError);
      throw authCreateError;
    }

    const newUser = authData.user;

    // Set default permissions based on role
    let defaultPermissions = {};
    if (role === 'admin') {
      defaultPermissions = {
        can_manage_users: true,
        can_manage_billing: true,
        can_manage_companies: true,
        can_view_logs: true,
        can_manage_feature_flags: false,
        can_create_admins: false
      };
    } else if (role === 'manager') {
      defaultPermissions = {
        can_manage_users: false,
        can_manage_billing: false,
        can_manage_companies: false,
        can_view_logs: true,
        can_manage_feature_flags: false,
        can_create_admins: false
      };
    }

    // Merge with custom permissions if provided
    const finalPermissions = { ...defaultPermissions, ...permissions };

    // Create admin_users record
    const { error: adminInsertError } = await supabaseAdmin
      .from('admin_users')
      .insert({
        user_id: newUser.id,
        role: role,
        permissions: finalPermissions,
        is_active: true,
        created_by: user.id
      });

    if (adminInsertError) {
      // If admin record creation fails, clean up the auth user
      await supabaseAdmin.auth.admin.deleteUser(newUser.id);
      throw adminInsertError;
    }

    // Get PrepFox company
    const { data: company, error: companyError } = await supabaseAdmin
      .from('companies')
      .select('*')
      .eq('name', 'PrepFox')
      .single();

    if (companyError) {
      console.error("Error finding PrepFox company:", companyError);
    } else {
      // Link admin to PrepFox company
      const { error: userCompanyError } = await supabaseAdmin
        .from('user_companies')
        .insert({
          user_id: newUser.id,
          company_id: company.id,
          role: role === 'admin' ? 'admin' : 'member',
          is_active: true
        });

      if (userCompanyError) {
        console.error("Error linking user to company:", userCompanyError);
      }
    }

    // Log the admin creation
    const { error: logError } = await supabaseAdmin
      .from('system_logs')
      .insert({
        admin_user_id: user.id,
        action: 'admin_user_created',
        target_type: 'admin_user',
        target_id: newUser.id,
        details: {
          email: email,
          role: role,
          created_by: user.email,
          permissions: finalPermissions
        }
      });

    if (logError) {
      console.error("Error creating log entry:", logError);
    }

    // Create welcome notification for new admin
    const { error: notificationError } = await supabaseAdmin
      .from('admin_notifications')
      .insert({
        admin_user_id: newUser.id,
        title: 'Welcome to PrepFox Admin',
        message: `Your admin account has been created with ${role} permissions. Please log in to access the admin dashboard.`,
        type: 'info'
      });

    if (notificationError) {
      console.error("Error creating notification:", notificationError);
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: "Admin user created successfully",
        data: {
          user_id: newUser.id,
          email: email,
          role: role,
          permissions: finalPermissions,
          display_name: displayName || email.split('@')[0]
        }
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );

  } catch {
    console.error("Error in admin user creation");
    return new Response(
      JSON.stringify({
        success: false,
        error: "Could not create admin user"
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      }
    );
  }
});