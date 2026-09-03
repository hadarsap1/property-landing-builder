import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { publicListing } from '@/lib/listings/adapt'
import {
  getListingsByAgency,
  getListingsByUser,
  createListing,
  generateUniqueSlug,
  generateUniqueSlugForUser,
} from '@/lib/db/queries/listings'

const ANON_LISTINGS_PER_DAY = 5

export async function GET(): Promise<NextResponse> {
  const session = await auth()

  if (session?.user?.agencyId) {
    const listings = await getListingsByAgency(session.user.agencyId)
    return NextResponse.json({ listings })
  }

  if (session?.user?.personalUserId) {
    const listings = await getListingsByUser(session.user.personalUserId)
    return NextResponse.json({ listings })
  }

  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await auth()

  let body: { title?: string; street?: string; city?: string } = {}
  try {
    body = (await req.json()) as typeof body
  } catch {
    // empty body is fine
  }

  const baseSlug = [body.street, body.city].filter(Boolean).join(' ') || 'listing'

  if (session?.user?.agencyId) {
    const slug = await generateUniqueSlug(session.user.agencyId, baseSlug)
    const listing = await createListing({
      agency_id: session.user.agencyId,
      agent_id: session.user.id ?? null,
      slug,
      title: body.title ?? null,
      street: body.street ?? null,
      city: body.city ?? null,
    })
    return NextResponse.json({ listing }, { status: 201 })
  }

  if (session?.user?.personalUserId) {
    const slug = await generateUniqueSlugForUser(session.user.personalUserId, baseSlug)
    const listing = await createListing({
      agency_id: null,
      user_id: session.user.personalUserId,
      slug,
      title: body.title ?? null,
      street: body.street ?? null,
      city: body.city ?? null,
    })
    return NextResponse.json({ listing }, { status: 201 })
  }

  // Anonymous users: rate-limit by IP (5 listings/IP/day) to prevent DB spam.
  // Only listings that were actually created count — a failed attempt must not
  // spend the quota, or a passing error locks the visitor out for the day.
  const anonRateLimit = await readAnonRateLimit(req)
  if (anonRateLimit.exceeded) {
    return NextResponse.json(
      { error: 'יותר מדי נכסים נוצרו מכתובת זו היום — נסה שוב מחר או הירשם בחינם' },
      { status: 429 }
    )
  }

  // An ownerless listing has no session to authorize edits against, and its id is
  // public (it is the /p/<id> URL). The edit token is the write credential — the
  // builder keeps it in localStorage and sends it back on every save.
  const editToken = randomBytes(24).toString('hex')
  const slug = `listing-${Date.now()}`
  try {
    const listing = await createListing({
      agency_id: null,
      user_id: null,
      slug,
      edit_token: editToken,
      title: body.title ?? null,
      street: body.street ?? null,
      city: body.city ?? null,
    })
    await anonRateLimit.count()
    // A listing whose edit_token column is missing keeps working without one
    // (see canWrite in [id]/route.ts) — don't hand the builder a dead credential.
    const token = listing.edit_token === editToken ? editToken : undefined
    return NextResponse.json({ listing: publicListing(listing), editToken: token }, { status: 201 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[listings] Anonymous create failed:', { message })
    return NextResponse.json({ error: 'לא הצלחנו לפתוח נכס חדש — נסה שוב' }, { status: 500 })
  }
}

/**
 * Daily per-IP cap for anonymous listings. Returns whether the caller is over
 * it, plus the counter to run once a listing really was created.
 */
async function readAnonRateLimit(
  req: NextRequest
): Promise<{ exceeded: boolean; count: () => Promise<void> }> {
  const noop = { exceeded: false, count: async () => {} }
  if (!process.env.KV_URL) return noop

  try {
    const { kv } = await import('@vercel/kv')
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
    const today = new Date().toISOString().slice(0, 10)
    const key = `rl:anon_listings:${ip}:${today}`
    const used = (await kv.get<number>(key)) ?? 0
    if (used >= ANON_LISTINGS_PER_DAY) return { exceeded: true, count: async () => {} }
    return {
      exceeded: false,
      count: async () => {
        try {
          const count = await kv.incr(key)
          if (count === 1) await kv.expire(key, 86_400)
        } catch { /* KV down — the cap is best-effort */ }
      },
    }
  } catch {
    return noop // KV down — allow through
  }
}
