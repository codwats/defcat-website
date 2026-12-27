// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const role = { current: 'admin' as string | null }
const remove = vi.fn()

vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, key: string) =>
    key === 'test-anon'
      ? {
          auth: {
            getUser: async () => ({ data: { user: { id: 'u' } }, error: null }),
          },
        }
      : {
          from: (table: string) =>
            table === 'profiles'
              ? {
                  select: () => ({
                    eq: () => ({
                      single: async () => ({ data: { role: role.current }, error: null }),
                    }),
                  }),
                }
              : {
                  delete: () => ({
                    eq: async (_col: string, value: string) => {
                      remove(value)
                      return { error: null }
                    },
                  }),
                },
        },
}))

const { DELETE } = await import('../route')

const call = () =>
  DELETE(
    new Request('http://test/api/admin/site-config/k', {
      method: 'DELETE',
      headers: { authorization: 'Bearer t' },
    }) as never,
    { params: Promise.resolve({ key: 'k' }) }
  )

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:9')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-anon')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service')
  remove.mockReset()
})

describe('DELETE /api/admin/site-config/[key]', () => {
  it.each(['admin', 'moderator', 'developer'])('lets %s delete a setting', async (r) => {
    role.current = r
    const res = await call()
    expect(res.status).toBe(200)
    expect(remove).toHaveBeenCalledWith('k')
  })

  it('refuses a regular user with 403 and deletes nothing', async () => {
    role.current = 'user'
    const res = await call()
    expect(res.status).toBe(403)
    expect(remove).not.toHaveBeenCalled()
  })
})
