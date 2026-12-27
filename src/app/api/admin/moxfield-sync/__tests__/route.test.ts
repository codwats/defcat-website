// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getUserWithRole = vi.fn()
vi.mock('@/lib/auth/core', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/core')>()),
  getUserWithRole: () => getUserWithRole(),
}))

const { POST } = await import('../route')

const fetchMock = vi.fn()
const call = (body: object, headers?: HeadersInit) =>
  POST(
    new Request('http://test/api/admin/moxfield-sync', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  )
const as = (role: string | null) =>
  getUserWithRole.mockResolvedValue(
    role ? { user: { id: 'u' }, role, patreonTier: null, patreonId: null } : null
  )

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:9') // dead address: nothing real is reachable
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
  fetchMock.mockReset().mockResolvedValue(new Response('{"success":true}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

describe('POST /api/admin/moxfield-sync', () => {
  it.each([
    [null, 401],
    ['user', 403],
    ['member', 403],
  ])('refuses role %s with %i and never calls mox-scraper', async (role, status) => {
    as(role)
    const res = await call({ handleDeletions: true })
    expect(res.status).toBe(status)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['moderator', 'admin', 'developer'])(
    'lets %s sync, forwarding only fetchCards and maxDecks',
    async (role) => {
      as(role)
      const res = await call({
        bookmarkId: 'other',
        fetchCards: true,
        maxDecks: 5,
        handleDeletions: true,
        pageSize: 1,
      })
      expect(res.status).toBe(200)
      expect(fetchMock).toHaveBeenCalledOnce()
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('http://127.0.0.1:9/functions/v1/mox-scraper')
      expect(JSON.parse(init.body)).toEqual({ fetchCards: true, maxDecks: 5 })
    }
  )

  it('sends the key on apikey only, because sb_secret_ keys are not valid Bearer tokens', async () => {
    as('admin')
    await call({})
    const headers = new Headers(fetchMock.mock.calls[0][1].headers)
    expect(headers.get('apikey')).toBe('test-key')
    expect(headers.has('Authorization')).toBe(false)
  })

  it('never sends x-sync-source, the header that lets mox-scraper delete decks', async () => {
    as('admin')
    await call({ 'x-sync-source': 'cron' }, { 'x-sync-source': 'cron' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(new Headers(init.headers).has('x-sync-source')).toBe(false)
    expect(url + init.body).not.toContain('x-sync-source')
  })
})
