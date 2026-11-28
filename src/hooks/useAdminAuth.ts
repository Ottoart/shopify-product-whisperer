import { useEffect } from 'react';
import { useSessionContext } from '@supabase/auth-helpers-react';
import { supabase } from '@/integrations/supabase/client';
import { useUserRole } from './usePermissions';

const ADMIN_ROLES = ['master_admin', 'admin', 'manager'];

export function useAdminAuth() {
  const { session, isLoading: sessionLoading } = useSessionContext();
  const { data: userRole, isLoading: roleLoading } = useUserRole();
  const role = userRole?.role;
  const isLoading = sessionLoading || Boolean(session && roleLoading);
  const isAdmin = !isLoading && Boolean(session && role && ADMIN_ROLES.includes(role));

  useEffect(() => {
    localStorage.removeItem('admin_session');
  }, []);

  const signIn = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      return { success: false, error: 'Invalid admin credentials' };
    }

    const result = await supabase.functions.invoke('admin-auth');
    if (result.error || !result.data?.success || result.data.user?.id !== data.session.user.id) {
      await supabase.auth.signOut({ scope: 'local' });
      return { success: false, error: 'Admin access required' };
    }

    return { success: true };
  };

  return {
    isLoading,
    signIn,
    isAuthenticated: isAdmin,
    isAdmin,
  };
}
