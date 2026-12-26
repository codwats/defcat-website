/**
 * Patreon API Client
 * Handles fetching user membership data and tier information
 */

import { logger } from '@/lib/observability/logger'
import type { PatreonTier } from '@/types/core'

interface PatreonSocialConnections {
  discord?: {
    user_id: string
    url?: string
  } | null
  twitter?: {
    user_id: string
    url?: string
  } | null
  youtube?: {
    user_id: string
    url?: string
  } | null
  twitch?: {
    user_id: string
    url?: string
  } | null
}

interface PatreonRelationshipRef {
  data: { id: string; type: string } | null
}

interface PatreonRelationshipRefList {
  data: Array<{ id: string; type: string }>
}

export interface PatreonMemberItem {
  id: string
  type: 'member'
  attributes: {
    currently_entitled_amount_cents: number
    patron_status: string
    pledge_cadence?: number | null
  }
  relationships?: {
    campaign?: PatreonRelationshipRef
    currently_entitled_tiers?: PatreonRelationshipRefList
  }
}

export interface PatreonTierItem {
  id: string
  type: 'tier'
  attributes: {
    title: string
    amount_cents: number
  }
}

interface PatreonCampaignItem {
  id: string
  type: 'campaign'
  attributes: {
    creation_name: string
  }
}

type PatreonIncludedItem = PatreonMemberItem | PatreonTierItem | PatreonCampaignItem

interface PatreonMember {
  data: {
    id: string
    attributes: {
      email: string
      full_name: string
      patron_status: string | null
      social_connections?: PatreonSocialConnections
    }
    relationships: {
      memberships: {
        data: Array<{ id: string; type: string }>
      }
    }
  }
  included?: PatreonIncludedItem[]
}

/**
 * Determine user's tier based on Patreon pledge amount
 * Thresholds match Patreon tier pricing:
 * - ArchMage: $250+ (Arch Mage [Custom Video])
 * - Wizard: $145+ (Wizard [Weekly Custom Deck])
 * - Duke: $50+ (Duke [Custom Deck!])
 * - Emissary: $30+ (Foreign Emissary [Deck Roast / Fix])
 * - Knight: $10+ (Knight of the Square Table)
 * - Citizen: <$10 (Citizen of the Land [Discord Access])
 */
export function determineTier(pledgeAmountCents: number): PatreonTier {
  if (pledgeAmountCents >= 25000) return 'ArchMage'
  if (pledgeAmountCents >= 14500) return 'Wizard'
  if (pledgeAmountCents >= 5000) return 'Duke'
  if (pledgeAmountCents >= 3000) return 'Emissary'
  if (pledgeAmountCents >= 1000) return 'Knight'
  return 'Citizen'
}

function isActiveMember(m: PatreonMemberItem): boolean {
  return (
    m.attributes.patron_status === 'active_patron' ||
    m.attributes.patron_status === 'declined_patron'
  )
}

/**
 * Monthly pledge in cents for a membership. Patreon sometimes reports $0 for an active patron:
 * then fall back to the amount of the tier the membership is entitled to.
 */
export function memberPledgeCents(
  member: PatreonMemberItem | undefined,
  tiers: PatreonTierItem[]
): number {
  if (!member) return 0
  const cents = member.attributes.currently_entitled_amount_cents || 0
  const entitledTierIds =
    member.relationships?.currently_entitled_tiers?.data?.map((t) => t.id) ?? []
  const tierCents = tiers.find((t) => entitledTierIds.includes(t.id))?.attributes.amount_cents
  // Annual pledges report the yearly amount; tier prices are monthly.
  const cadence = member.attributes.pledge_cadence ?? 1
  if (cadence > 1) return tierCents ?? Math.round(cents / cadence)
  if (cents > 0 || member.attributes.patron_status !== 'active_patron') return cents
  return tierCents ?? 0
}

/**
 * Tier for each Patreon user ID among the campaign's members, read with the creator's token.
 * Former patrons and declined-then-lapsed members get Citizen, as at login.
 * Throws on any failed page, so a partial list never demotes members.
 */
export async function fetchCampaignTiers(
  creatorToken: string,
  campaignId: string
): Promise<Map<string, PatreonTier>> {
  const tiersByUser = new Map<string, PatreonTier>()
  let url: string | undefined =
    `https://www.patreon.com/api/oauth2/v2/campaigns/${campaignId}/members` +
    '?include=user,currently_entitled_tiers' +
    '&fields%5Bmember%5D=currently_entitled_amount_cents,patron_status,pledge_cadence' +
    '&fields%5Btier%5D=title,amount_cents&page%5Bcount%5D=1000'

  while (url) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${creatorToken}` } })
    if (!response.ok) {
      throw new Error(
        `Patreon campaign members request failed: ${response.status} ${response.statusText}`
      )
    }
    const page: {
      data: Array<PatreonMemberItem & { relationships?: { user?: PatreonRelationshipRef } }>
      included?: PatreonIncludedItem[]
      links?: { next?: string }
    } = await response.json()
    const tiers = (page.included ?? []).filter((i): i is PatreonTierItem => i.type === 'tier')

    for (const member of page.data) {
      const userId = member.relationships?.user?.data?.id
      if (userId) {
        tiersByUser.set(
          userId,
          determineTier(isActiveMember(member) ? memberPledgeCents(member, tiers) : 0)
        )
      }
    }
    url = page.links?.next
  }

  return tiersByUser
}

export interface PatreonMembershipResult {
  tier: PatreonTier
  patreonId: string
  discordId: string | null
}

/**
 * Fetch user's Patreon membership data including social connections
 */
export async function fetchPatreonMembership(
  accessToken: string
): Promise<PatreonMembershipResult> {
  const response = await fetch(
    'https://www.patreon.com/api/oauth2/v2/identity?include=memberships,memberships.campaign,memberships.currently_entitled_tiers&fields[user]=email,full_name,social_connections&fields[member]=currently_entitled_amount_cents,patron_status,pledge_cadence&fields[tier]=title,amount_cents&fields[campaign]=creation_name',
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    }
  )

  if (!response.ok) {
    const errorText = await response.text()
    logger.error('Patreon API request failed', undefined, {
      status: response.status,
      statusText: response.statusText,
    })
    throw new Error(`Patreon API error: ${response.statusText}`)
  }

  const data: PatreonMember = await response.json()

  // Extract Discord ID from social connections
  const discordId = data.data.attributes.social_connections?.discord?.user_id || null

  // Extract user ID
  const patreonId = data.data.id

  // Separate included items by type
  const members = data.included?.filter((i): i is PatreonMemberItem => i.type === 'member') ?? []
  const tiers = data.included?.filter((i): i is PatreonTierItem => i.type === 'tier') ?? []
  const campaigns =
    data.included?.filter((i): i is PatreonCampaignItem => i.type === 'campaign') ?? []

  logger.info('Patreon membership data retrieved', {
    patreonId,
    members: members.map((m) => ({
      id: m.id,
      patronStatus: m.attributes.patron_status,
      pledgeCents: m.attributes.currently_entitled_amount_cents,
      campaignId: m.relationships?.campaign?.data?.id,
    })),
    tiers: tiers.map((t) => ({
      id: t.id,
      title: t.attributes.title,
      amountCents: t.attributes.amount_cents,
    })),
    campaigns: campaigns.map((c) => ({
      id: c.id,
      name: c.attributes.creation_name,
    })),
    hasDiscordLinked: !!discordId,
  })

  // Filter to active memberships
  const activeMembers = members.filter(isActiveMember)

  // Pick the right membership: filter by campaign ID if configured, else use highest pledge
  const campaignId = process.env.PATREON_CAMPAIGN_ID
  let activeMembership: PatreonMemberItem | undefined

  if (campaignId) {
    activeMembership = activeMembers.find((m) => m.relationships?.campaign?.data?.id === campaignId)
    if (!activeMembership && activeMembers.length > 0) {
      logger.warn('No membership found for configured campaign, check PATREON_CAMPAIGN_ID', {
        patreonId,
        configuredCampaignId: campaignId,
        availableCampaignIds: activeMembers.map((m) => m.relationships?.campaign?.data?.id),
      })
    }
  } else {
    // No campaign ID configured - pick membership with highest pledge
    activeMembership = activeMembers.sort(
      (a, b) =>
        b.attributes.currently_entitled_amount_cents - a.attributes.currently_entitled_amount_cents
    )[0]

    if (activeMembers.length > 1) {
      logger.warn(
        'Multiple active memberships found. Set PATREON_CAMPAIGN_ID env var to filter to your campaign.',
        {
          patreonId,
          memberships: activeMembers.map((m) => ({
            campaignId: m.relationships?.campaign?.data?.id,
            pledgeCents: m.attributes.currently_entitled_amount_cents,
          })),
        }
      )
    }
  }

  const pledgeAmountCents = memberPledgeCents(activeMembership, tiers)

  if (!activeMembership) {
    logger.warn('No active Patreon membership found', {
      patreonId,
      includedCount: data.included?.length ?? 0,
      memberStatuses: members.map((m) => m.attributes.patron_status),
    })
  }

  const tier = determineTier(pledgeAmountCents)

  logger.info('Patreon tier determined', {
    patreonId,
    pledgeAmountCents,
    tier,
    campaignId: activeMembership?.relationships?.campaign?.data?.id,
    patronStatus: activeMembership?.attributes.patron_status ?? 'no_membership',
  })

  return { tier, patreonId, discordId }
}

/**
 * Exchange OAuth code for access token
 */
export async function exchangeCodeForToken(code: string, redirectUri: string): Promise<string> {
  const data = await requestToken({
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  })
  logger.info('Patreon token exchange successful')
  return data.access_token
}

/**
 * Get a new creator access token. Patreon also returns a new refresh token and the old one
 * stops working, so the caller must save the new one before it does anything else.
 */
export async function refreshCreatorToken(
  refreshToken: string
): Promise<{ accessToken: string; refreshToken: string }> {
  const data = await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken })
  return { accessToken: data.access_token, refreshToken: data.refresh_token }
}

async function requestToken(
  params: Record<string, string>
): Promise<{ access_token: string; refresh_token: string }> {
  const response = await fetch('https://www.patreon.com/api/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      ...params,
      client_id: process.env.PATREON_CLIENT_ID!,
      client_secret: process.env.PATREON_CLIENT_SECRET!,
    }).toString(),
  })

  if (!response.ok) {
    logger.error('Patreon token request failed', undefined, {
      grantType: params.grant_type,
      status: response.status,
      statusText: response.statusText,
    })
    throw new Error(`Patreon token request failed: ${response.status} ${response.statusText}`)
  }

  return response.json()
}
