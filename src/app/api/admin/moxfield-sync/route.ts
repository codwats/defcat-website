import { NextResponse } from 'next/server'
import { requireModerator } from '@/lib/auth/api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const auth = await requireModerator()
  if (!auth.ok) return auth.response

  try {
    // Allow-list: callers can never set mox-scraper's other options (deletions, list ID, page size).
    const { fetchCards, maxDecks } = await request.json()

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Missing Supabase credentials')
    }

    const response = await fetch(`${supabaseUrl}/functions/v1/mox-scraper`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseKey, // not Authorization: sb_secret_ keys are not JWTs
      },
      body: JSON.stringify({ fetchCards, maxDecks }),
    })

    const data = await response.json()
    return NextResponse.json(data, { status: response.status })
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
