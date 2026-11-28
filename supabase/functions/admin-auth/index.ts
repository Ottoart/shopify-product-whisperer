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
    const auth = await validateAdminAuth(req.headers.get('Authorization'), ['master_admin', 'admin', 'manager']);
    if (auth.error) {
      return Response.json({ success: false, error: auth.error }, { status: auth.status, headers });
    }

    return Response.json({
      success: true,
      user: { id: auth.user.id, role: auth.adminRole },
    }, { headers });
  } catch {
    return Response.json({ success: false, error: 'Admin service unavailable' }, { status: 503, headers });
  }
});
