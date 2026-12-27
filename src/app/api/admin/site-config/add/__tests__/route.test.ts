// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const role = { current: 'admin' as string | null }
const insert = vi.fn()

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
                  insert: (row: object) => {
                    insert(row)
                    return {
                      select: () => ({
                        single: async () => ({ data: row, error: null }),
                      }),
                    }
                  },
                },
        },
}))

const { POST } = await import('../route')

const call = () =>
  POST(
    new Request('http://test/api/admin/site-config/add', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'k', category: 'c' }),
    }) as never
  )

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:9')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-anon')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service')
  insert.mockReset()
})

describe('POST /api/admin/site-config/add', () => {
  it.each(['admin', 'moderator', 'developer'])('lets %s add a setting', async (r) => {
    role.current = r
    const res = await call()
    expect(res.status).toBe(200)
    expect(insert).toHaveBeenCalledOnce()
  })

  it('refuses a regular user with 403 and inserts nothing', async () => {
    role.current = 'user'
    const res = await call()
    expect(res.status).toBe(403)
    expect(insert).not.toHaveBeenCalled()
  })
})
