import { serve } from 'https://deno.land/std@0.190.0/http/server.ts';
import { validateAdminAuth } from '../_shared/admin-auth.ts';
import { corsHeaders } from '../_shared/cors.ts';

const headers = { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') {
    return Response.json({ success: false, error: 'Method not allowed' }, { status: 405, headers });
  }

  try {
    const auth = await validateAdminAuth(req.headers.get('Authorization'));
    if (auth.error) {
      return Response.json({ success: false, error: auth.error }, { status: auth.status, headers });
    }

    const body = await req.json().catch(() => null);
    if (body?.data_type === 'admin_users') {
      const { data, error } = await auth.supabase
        .from('admin_users')
        .select('user_id, role')
        .eq('is_active', true);
      if (error) throw error;

      return Response.json({ success: true, data }, { headers });
    }

    if (body?.data_type === 'all_users') {
      const { data, error } = await auth.supabase
        .from('profiles')
        .select('id, user_id, display_name, phone, created_at');
      if (error) throw error;

      return Response.json({ success: true, data }, { headers });
    }

    if (body?.action === 'get_users') {
      const { data, error } = await auth.supabase.auth.admin.listUsers();
      if (error) throw error;

      const users = data.users.map((user) => ({
        id: user.id,
        email: user.email ?? '',
        display_name: typeof user.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : undefined,
        created_at: user.created_at,
      }));
      return Response.json({ success: true, users }, { headers });
    }

    return Response.json({ success: false, error: 'Unsupported admin request' }, { status: 400, headers });
  } catch {
    return Response.json({ success: false, error: 'Could not load admin data' }, { status: 500, headers });
  }
});
