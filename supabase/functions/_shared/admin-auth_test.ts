import { assertEquals } from 'https://deno.land/std@0.190.0/testing/asserts.ts';
import { validateAdminAuth } from './admin-auth.ts';

const userId = '7f5cd5e3-bf76-40db-91c5-d7a91d564360';
const token = 'test-user-session';

async function withMockAuth(
  authStatus: number,
  roles: string[],
  run: (paths: string[]) => Promise<void>,
) {
  const endpoint = 'https://supabase-test.invalid';
  const originalFetch = globalThis.fetch;
  const previousUrl = Deno.env.get('SUPABASE_URL');
  const previousKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const paths: string[] = [];
  Deno.env.set('SUPABASE_URL', endpoint);
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'test-service-key');

  globalThis.fetch = (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    assertEquals(url.origin, endpoint);
    paths.push(url.pathname);
    if (url.pathname === '/auth/v1/user') {
      assertEquals(req.headers.get('authorization'), `Bearer ${token}`);
      const body = authStatus === 200 ? { id: userId, aud: 'authenticated' } : { message: 'Rejected' };
      return Promise.resolve(Response.json(body, { status: authStatus }));
    }

    assertEquals(url.pathname, '/rest/v1/admin_users');
    assertEquals(url.searchParams.get('user_id'), `eq.${userId}`);
    assertEquals(url.searchParams.get('is_active'), 'eq.true');
    return Promise.resolve(Response.json(roles.map((role) => ({ role }))));
  };

  try {
    await run(paths);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) Deno.env.delete('SUPABASE_URL');
    else Deno.env.set('SUPABASE_URL', previousUrl);
    if (previousKey === undefined) Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY');
    else Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', previousKey);
  }
}

Deno.test('rejects missing or malformed authorization before accessing Supabase', async () => {
  assertEquals((await validateAdminAuth(null)).status, 401);
  assertEquals((await validateAdminAuth('Basic invalid')).status, 401);
  assertEquals((await validateAdminAuth('Bearer first,second')).status, 401);
});

Deno.test('rejects a token denied by Supabase Auth before querying roles', async () => {
  await withMockAuth(401, [], async (paths) => {
    const result = await validateAdminAuth(`Bearer ${token}`);
    assertEquals(result.status, 401);
    assertEquals(paths, ['/auth/v1/user']);
  });
});

Deno.test('requires an active privileged row tied to the verified user', async () => {
  await withMockAuth(200, [], async () => {
    assertEquals((await validateAdminAuth(`Bearer ${token}`)).status, 403);
  });
  await withMockAuth(200, ['manager'], async () => {
    assertEquals((await validateAdminAuth(`Bearer ${token}`)).status, 403);
  });
  await withMockAuth(200, ['admin'], async () => {
    const result = await validateAdminAuth(`Bearer ${token}`);
    assertEquals(result.user?.id, userId);
    assertEquals(result.adminRole, 'admin');
    assertEquals((await validateAdminAuth(`Bearer ${token}`, ['master_admin'])).status, 403);
  });
});
