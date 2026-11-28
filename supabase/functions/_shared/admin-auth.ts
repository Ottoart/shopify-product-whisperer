import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

export type AdminRole = 'master_admin' | 'admin' | 'manager';

export async function validateAdminAuth(
  authHeader: string | null,
  allowedRoles: readonly AdminRole[] = ['master_admin', 'admin'],
) {
  const token = authHeader?.match(/^Bearer ([^\s,]+)$/i)?.[1];
  if (!token) {
    return { error: 'Authentication required', status: 401 } as const;
  }

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    return { error: 'Admin service unavailable', status: 503 } as const;
  }

  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error: authError } = await supabase.auth.getUser(token);
  if (authError || !user) {
    return { error: 'Authentication required', status: 401 } as const;
  }

  const { data: admin, error: adminError } = await supabase
    .from('admin_users')
    .select('role')
    .eq('user_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (adminError) {
    return { error: 'Admin service unavailable', status: 503 } as const;
  }
  const role: AdminRole | undefined = allowedRoles.find((allowedRole) => allowedRole === admin?.role);
  if (!role) {
    return { error: 'Admin access required', status: 403 } as const;
  }

  return { user, adminRole: role, supabase };
}
