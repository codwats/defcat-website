/**
 * Tests for Patreon API client
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { determineTier, fetchCampaignTiers, refreshCreatorToken } from '../patreon'

describe('Patreon API', () => {
  describe('determineTier', () => {
    it('should return Citizen tier for $0', () => {
      expect(determineTier(0)).toBe('Citizen')
    })

    it('should return Citizen tier for amounts below $10', () => {
      expect(determineTier(200)).toBe('Citizen') // $2
      expect(determineTier(500)).toBe('Citizen') // $5
      expect(determineTier(999)).toBe('Citizen') // $9.99
    })

    it('should return Knight tier for $10-$29.99', () => {
      expect(determineTier(1000)).toBe('Knight') // $10 exactly
      expect(determineTier(1500)).toBe('Knight') // $15
      expect(determineTier(2999)).toBe('Knight') // $29.99
    })

    it('should return Emissary tier for $30-$49.99', () => {
      expect(determineTier(3000)).toBe('Emissary') // $30 exactly
      expect(determineTier(4000)).toBe('Emissary') // $40
      expect(determineTier(4999)).toBe('Emissary') // $49.99
    })

    it('should return Duke tier for $50-$144.99', () => {
      expect(determineTier(5000)).toBe('Duke') // $50 exactly
      expect(determineTier(10000)).toBe('Duke') // $100
      expect(determineTier(14499)).toBe('Duke') // $144.99
    })

    it('should return Wizard tier for $145-$249.99', () => {
      expect(determineTier(14500)).toBe('Wizard') // $145 exactly
      expect(determineTier(20000)).toBe('Wizard') // $200
      expect(determineTier(24999)).toBe('Wizard') // $249.99
    })

    it('should return ArchMage tier for $250+', () => {
      expect(determineTier(25000)).toBe('ArchMage') // $250 exactly
      expect(determineTier(50000)).toBe('ArchMage') // $500
      expect(determineTier(100000)).toBe('ArchMage') // $1000
    })

    it('should handle edge cases at tier boundaries', () => {
      expect(determineTier(999)).toBe('Citizen') // Just below Knight
      expect(determineTier(1000)).toBe('Knight') // Knight threshold
      expect(determineTier(2999)).toBe('Knight') // Just below Emissary
      expect(determineTier(3000)).toBe('Emissary') // Emissary threshold
      expect(determineTier(4999)).toBe('Emissary') // Just below Duke
      expect(determineTier(5000)).toBe('Duke') // Duke threshold
      expect(determineTier(14499)).toBe('Duke') // Just below Wizard
      expect(determineTier(14500)).toBe('Wizard') // Wizard threshold
      expect(determineTier(24999)).toBe('Wizard') // Just below ArchMage
      expect(determineTier(25000)).toBe('ArchMage') // ArchMage threshold
    })
  })
})

describe('fetchCampaignTiers', () => {
  afterEach(() => vi.unstubAllGlobals())

  const member = (userId: string, status: string, cents: number, tierIds: string[] = []) => ({
    id: `m-${userId}`,
    type: 'member',
    attributes: { patron_status: status, currently_entitled_amount_cents: cents },
    relationships: {
      user: { data: { id: userId, type: 'user' } },
      currently_entitled_tiers: { data: tierIds.map((id) => ({ id, type: 'tier' })) },
    },
  })

  it('maps every page of members to a tier', async () => {
    const pages = [
      {
        data: [member('duke', 'active_patron', 5000), member('gone', 'former_patron', 5000)],
        links: { next: 'https://www.patreon.com/next' },
      },
      {
        // Patreon's $0 bug: use the entitled tier's amount.
        data: [
          member('zero', 'active_patron', 0, ['t1']),
          // Annual pledges report the yearly amount: $18/yr on the $2 tier is a Citizen.
          {
            ...member('annual', 'active_patron', 1800, ['t2']),
            attributes: {
              patron_status: 'active_patron',
              currently_entitled_amount_cents: 1800,
              pledge_cadence: 12,
            },
          },
        ],
        included: [
          { id: 't1', type: 'tier', attributes: { title: 'Knight', amount_cents: 1000 } },
          { id: 't2', type: 'tier', attributes: { title: 'Citizen', amount_cents: 200 } },
        ],
      },
    ]
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(pages.shift())))
    vi.stubGlobal('fetch', fetchMock)

    const tiers = await fetchCampaignTiers('token', 'campaign')

    expect(Object.fromEntries(tiers)).toEqual({
      duke: 'Duke',
      gone: 'Citizen',
      zero: 'Knight',
      annual: 'Citizen',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws when a page fails, so a partial list demotes no one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 401 }))
    )
    await expect(fetchCampaignTiers('bad', 'campaign')).rejects.toThrow('401')
  })
})

describe('refreshCreatorToken', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('trades the refresh token for a new access token and a new refresh token', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ access_token: 'new-access', refresh_token: 'new-refresh' }))
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(refreshCreatorToken('old-refresh')).resolves.toEqual({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    })
    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body))
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('old-refresh')
  })

  it('throws when Patreon refuses the refresh token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('invalid_grant', { status: 401 }))
    )
    await expect(refreshCreatorToken('stale')).rejects.toThrow('401')
  })
})
