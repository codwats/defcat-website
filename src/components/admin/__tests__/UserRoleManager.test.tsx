import { createClient } from '@supabase/supabase-js'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Real supabase-js, so the queries are the real ones; only HTTP and the login are faked.
// One client for all calls, as createBrowserClient gives in a browser.
vi.mock('@/lib/supabase/client', () => {
  const client = createClient('http://db.test', 'anon', { auth: { persistSession: false } })
  client.auth.getSession = async () =>
    ({ data: { session: { access_token: 't' } }, error: null }) as never
  return { createClient: () => client }
})

const { UserRoleManager } = await import('../UserRoleManager')

const member = (email: string) => ({
  id: email,
  email,
  role: 'user',
  patreon_tier: 'Knight',
  tier_locked: false,
  created_at: '2026-01-01T00:00:00Z',
  user_credits: { credits: { deck: 3, roast: 1 } },
})

const fullPage = [
  member('zed@example.com'),
  ...Array.from({ length: 49 }, (_, i) => member(`user${i}@example.com`)),
]

let requests: { method: string; url: URL; body?: unknown }[]
/** Answers for one page of profiles; a test swaps it to control what the database returns. */
let profilePage: (url: URL) => Promise<Response> | Response
let countsFail: boolean

const json = (body: unknown, total?: number) =>
  new Response(body === null ? null : JSON.stringify(body), {
    headers: {
      'content-type': 'application/json',
      ...(total === undefined ? {} : { 'content-range': `0-0/${total}` }),
    },
  })

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {} // Radix Select calls it; jsdom has none
  requests = []
  countsFail = false
  profilePage = () => json([member('zed@example.com')], 412)
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://site.test')
    const method = init.method ?? 'GET'
    requests.push({ method, url, body: init.body })
    if (url.pathname === '/rest/v1/profiles') {
      if (method !== 'HEAD') return profilePage(url)
      if (countsFail) return new Response(null, { status: 500 })
      const tier = url.searchParams.get('patreon_tier')
      return json(null, tier === 'eq.Knight' ? 301 : tier === 'is.null' ? 7 : tier ? 0 : 412)
    }
    if (url.pathname === '/rest/v1/deck_submissions') {
      return json([{ user_id: 'zed@example.com' }, { user_id: 'zed@example.com' }])
    }
    return json({ success: true, message: 'Added 1 deck credit(s)' })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const pageRequests = () =>
  requests.filter((r) => r.method === 'GET' && r.url.pathname === '/rest/v1/profiles')
const lastPage = () => pageRequests().at(-1)!.url.searchParams

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const show = () => render(<UserRoleManager currentUserRole="admin" />)
const search = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText(/search users/i), { target: { value } })

const dbDown = () => new Response('{"message":"db down"}', { status: 500 })
const isDisabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled
/** The tier and role dropdowns of the first user card. */
const tierSelect = () => screen.getAllByRole('combobox')[0]
const roleSelect = () => screen.getAllByRole('combobox')[1]
const choose = async (select: HTMLElement, option: string) => {
  fireEvent.keyDown(select, { key: 'Enter' })
  fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' })
}

describe('UserRoleManager', () => {
  it('loads one page with credits and submissions, and counts tiers over all profiles', async () => {
    show()

    await screen.findByText('zed@example.com')
    expect(screen.getByText('Deck: 3')).toBeTruthy()
    expect(screen.getByText('Roast: 1')).toBeTruthy()
    expect(screen.getByText('Subs: 2')).toBeTruthy()
    await screen.findByRole('button', { name: 'Knight (301)' })
    expect(screen.getByRole('button', { name: 'All (412)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'No Tier (7)' })).toBeTruthy()

    expect(pageRequests()).toHaveLength(1)
    expect(lastPage().get('limit')).toBe('50')
    const paths = requests.map((r) => r.url.pathname)
    expect(paths.filter((p) => p === '/rest/v1/deck_submissions')).toHaveLength(1)
    expect(paths).not.toContain('/rest/v1/user_credits')
  })

  it('searches email and Moxfield username in the database, taking the text literally', async () => {
    show()
    await screen.findByText('zed@example.com')

    search(String.raw`a_b%,(c).*"\ `)

    const literal = String.raw`"a_b%,\\(c\\)\\.\\*\"\\\\"`
    await waitFor(() =>
      expect(lastPage().get('or')).toBe(
        `(email.imatch.${literal},moxfield_username.imatch.${literal})`
      )
    )
  })

  it('applies tier and role filters in the database', async () => {
    show()
    await screen.findByText('zed@example.com')

    click(/^Knight/)
    click('Admin')
    await waitFor(() => expect(lastPage().get('role')).toBe('eq.admin'))
    expect(lastPage().get('patreon_tier')).toBe('eq.Knight')

    // Missing values count as no tier and as the plain user role.
    click(/^No Tier/)
    click('User')
    search('zed')
    await waitFor(() =>
      expect(lastPage().getAll('or')).toEqual([
        '(email.imatch."zed",moxfield_username.imatch."zed")',
        '(role.is.null,role.eq.user)',
      ])
    )
    expect(lastPage().get('patreon_tier')).toBe('is.null')
    expect(lastPage().get('role')).toBeNull()
  })

  it('stays on the same page and filter after a grant, and returns to page 1 on a new filter', async () => {
    profilePage = () => json(fullPage, 120)
    show()
    await screen.findByText('Showing 1–50 of 120 users')

    click(/^Knight/)
    await waitFor(() =>
      expect(isDisabled(screen.getByRole('button', { name: 'Next' }))).toBe(false)
    )
    click('Next')
    await screen.findByText('Showing 51–100 of 120 users')
    const before = pageRequests().length

    click('Grant credits to zed@example.com')
    click('Grant Credits')
    await screen.findByText('Added 1 deck credit(s)')
    await waitFor(() => expect(pageRequests().length).toBe(before + 1))
    expect(lastPage().get('offset')).toBe('50')
    expect(lastPage().get('patreon_tier')).toBe('eq.Knight')

    click(/^Duke/)
    await waitFor(() => expect(lastPage().get('patreon_tier')).toBe('eq.Duke'))
    expect(lastPage().get('offset')).toBe('0')
  })

  it('steps back when the page no longer exists', async () => {
    // PostgREST answers 416 to an offset past the last row.
    profilePage = (url) =>
      url.searchParams.get('offset') === '0'
        ? json(fullPage, 51)
        : new Response('{"code":"PGRST103","message":"Requested range not satisfiable"}', {
            status: 416,
          })
    show()
    await screen.findByText('Showing 1–50 of 51 users')

    click('Next')

    await waitFor(() => expect(pageRequests()).toHaveLength(3))
    expect(lastPage().get('offset')).toBe('0')
    await screen.findByText('Showing 1–50 of 51 users')
    expect(screen.queryByText('Failed to load users')).toBeNull()
  })

  it('ignores a slow answer to an earlier search', async () => {
    let answerSlow = () => {}
    profilePage = (url) => {
      const or = url.searchParams.get('or') ?? ''
      if (or.includes('"al"')) return json([member('alice@example.com')], 1)
      if (!or) return json([member('zed@example.com')], 412)
      return new Promise<Response>((resolve) => {
        answerSlow = () => resolve(json([member('amy@example.com')], 2))
      })
    }
    show()
    await screen.findByText('zed@example.com')

    search('a')
    await waitFor(() => expect(pageRequests()).toHaveLength(2))
    search('al')
    await screen.findByText('alice@example.com')
    answerSlow()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(screen.queryByText('amy@example.com')).toBeNull()
    expect(screen.getByText('alice@example.com')).toBeTruthy()
  })

  it.each([
    ['tier', tierSelect, 'Duke', 'update-tier', { userId: 'zed@example.com', tier: 'Duke' }],
    [
      'role',
      roleSelect,
      'Moderator',
      'update-role',
      { userId: 'zed@example.com', role: 'moderator' },
    ],
  ])('changes a %s and shows the reloaded user', async (_, select, option, route, body) => {
    show()
    await screen.findByText('zed@example.com')
    profilePage = () =>
      json([{ ...member('zed@example.com'), role: 'moderator', patreon_tier: 'Duke' }], 412)

    await choose(select(), option)

    await waitFor(() => expect(select().textContent).toBe(option))
    const post = requests.find((r) => r.method === 'POST')
    expect(post?.url.pathname).toBe(`/api/admin/users/${route}`)
    expect(JSON.parse(post?.body as string)).toEqual(body)
  })

  it('keeps the success message when the reload after a change fails', async () => {
    show()
    await screen.findByRole('button', { name: 'Knight (301)' })
    await screen.findByText('zed@example.com')
    profilePage = dbDown
    countsFail = true

    click('Grant credits to zed@example.com')
    click('Grant Credits')

    await screen.findByText('Failed to load users')
    await screen.findByText('Failed to load tier counts')
    expect(screen.getByText('Added 1 deck credit(s)')).toBeTruthy()
  })

  it('hides the old users when a load fails, and clears the error on the next good load', async () => {
    show()
    await screen.findByText('zed@example.com')

    profilePage = dbDown
    click(/^Duke/)
    await screen.findByText('Failed to load users')
    expect(screen.queryByText('zed@example.com')).toBeNull()
    expect(screen.queryByText(/^Showing/)).toBeNull()
    expect(screen.queryByText(/No users found/)).toBeNull()

    profilePage = () => json([member('amy@example.com')], 1)
    click(/^Knight/)
    await screen.findByText('amy@example.com')
    expect(screen.queryByText('Failed to load users')).toBeNull()
  })

  it('shows the range of the rows on screen, and a loading text while the next page loads', async () => {
    let answer = () => {}
    profilePage = (url) =>
      url.searchParams.get('offset') === '0'
        ? json(fullPage, 412)
        : new Promise<Response>((resolve) => {
            answer = () => resolve(json([member('amy@example.com'), member('bob@example.com')], 52))
          })
    show()
    await screen.findByText('Showing 1–50 of 412 users')

    click('Next')
    expect(screen.queryByText(/^Showing/)).toBeNull()
    expect(screen.getByText('Loading users...')).toBeTruthy()
    await waitFor(() => expect(pageRequests()).toHaveLength(2))
    answer()

    await screen.findByText('Showing 51–52 of 52 users')
    expect(screen.queryByText('Loading users...')).toBeNull()
  })

  it('keeps the controls disabled until the reload after a change is done', async () => {
    show()
    await screen.findByText('zed@example.com')
    let answer = () => {}
    profilePage = () =>
      new Promise<Response>((resolve) => {
        answer = () => resolve(json([member('zed@example.com')], 412))
      })

    await choose(tierSelect(), 'Duke')
    await waitFor(() => expect(pageRequests()).toHaveLength(2))
    const controls = () => [
      tierSelect(),
      roleSelect(),
      screen.getByRole('button', { name: 'Grant credits to zed@example.com' }),
      screen.getByRole('button', { name: 'Next' }),
    ]
    expect(controls().map(isDisabled)).toEqual([true, true, true, true])

    answer()
    await waitFor(() => expect(controls().map(isDisabled)).toEqual([false, false, false, false]))
  })
})
