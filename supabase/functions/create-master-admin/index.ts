import { serve } from 'https://deno.land/std@0.190.0/http/server.ts';
import { corsHeaders } from '../_shared/cors.ts';

serve((req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  return Response.json(
    { success: false, error: 'Master administrators must be provisioned by a Supabase project operator' },
    { status: 410, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
  );
});
