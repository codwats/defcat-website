/**
 * Monthly Patreon tier sync, called by pg_cron before the credit distribution.
 * Tiers were only read at login, so members who changed pledge and stayed logged in
 * kept their old tier and its monthly credits.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { fetchCampaignTiers, refreshCreatorToken } from '@/lib/api/patreon'
import { logger } from '@/lib/observability/logger'
import { createAdminClient } from '@/lib/supabase/admin'
import type { PatreonTier } from '@/types/core'

export const dynamic = 'force-dynamic'

function isCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const digest = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(digest(token), digest(secret))
}

interface ProfileTier {
  id: string
  patreon_id: string | null
  patreon_tier: string | null
  tier_locked: boolean | null
}

function tierChanges(profiles: ProfileTier[], patreonTiers: Map<string, PatreonTier>) {
  return profiles.flatMap((p) => {
    if (p.tier_locked || !p.patreon_id) return []
    // Not a member of the campaign (cancelled long ago): Citizen, as at login.
    const to = patreonTiers.get(p.patreon_id) ?? 'Citizen'
    return to === p.patreon_tier ? [] : [{ id: p.id, from: p.patreon_tier, to }]
  })
}

/**
 * Creator access tokens expire after about a month, so get a new one on each run.
 * Patreon replaces the refresh token too: save the new one first, or the next run cannot renew.
 */
async function renewCreatorToken(
  adminClient: ReturnType<typeof createAdminClient>
): Promise<string> {
  const { data: stored, error } = await adminClient
    .from('patreon_creator_token')
    .select('refresh_token')
    .maybeSingle()
  if (error) throw error
  // The env var seeds the first run; after that the table holds the current token.
  const refreshToken = stored?.refresh_token ?? process.env.PATREON_CREATOR_REFRESH_TOKEN
  if (!refreshToken)
    throw new Error('No Patreon creator refresh token: set PATREON_CREATOR_REFRESH_TOKEN')

  const fresh = await refreshCreatorToken(refreshToken)
  const { error: saveError } = await adminClient
    .from('patreon_creator_token')
    .upsert({ id: true, refresh_token: fresh.refreshToken, updated_at: new Date().toISOString() })
  if (saveError) {
    logger.error(
      'Patreon tier sync: new refresh token not saved; the creator must authorize the app again'
    )
    throw saveError
  }
  return fresh.accessToken
}

export async function POST(request: Request) {
  if (!isCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const campaignId = process.env.PATREON_CAMPAIGN_ID
  if (!campaignId) {
    logger.error('Patreon tier sync: PATREON_CAMPAIGN_ID not set')
    return NextResponse.json({ error: 'Patreon tier sync is not configured' }, { status: 500 })
  }

  try {
    const adminClient = createAdminClient()
    const creatorToken = await renewCreatorToken(adminClient)
    const patreonTiers = await fetchCampaignTiers(creatorToken, campaignId)
    // An empty list means a wrong campaign or token, not a campaign with no members: demote no one.
    if (patreonTiers.size === 0) {
      logger.error('Patreon tier sync: Patreon returned no members, nothing changed')
      return NextResponse.json({ error: 'Patreon returned no members' }, { status: 502 })
    }

    // shortcut: one request reads at most 1000 profiles (PostgREST max rows); page it past that.
    const { data: profiles, error } = await adminClient
      .from('profiles')
      .select('id, patreon_id, patreon_tier, tier_locked')
      .not('patreon_id', 'is', null)
    if (error) throw error

    const changes = tierChanges(profiles, patreonTiers)

    for (const tier of new Set(changes.map((c) => c.to))) {
      const ids = changes.filter((c) => c.to === tier).map((c) => c.id)
      const { error: updateError } = await adminClient
        .from('profiles')
        .update({ patreon_tier: tier, updated_at: new Date().toISOString() })
        .in('id', ids)
      if (updateError) throw updateError
    }

    logger.info('Patreon tier sync complete', {
      members: patreonTiers.size,
      profiles: profiles.length,
      changed: changes.length,
      changes,
    })
    return NextResponse.json({ members: patreonTiers.size, profiles: profiles.length, changes })
  } catch (error) {
    logger.error('Patreon tier sync failed', error instanceof Error ? error : undefined)
    return NextResponse.json({ error: 'Patreon tier sync failed' }, { status: 500 })
  }
}
