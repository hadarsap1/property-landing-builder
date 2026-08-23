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

  // Anonymous users: rate-limit by IP (5 listings/IP/day) to prevent DB spam
  if (process.env.KV_URL) {
    try {
      const { kv } = await import('@vercel/kv')
      const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
      const today = new Date().toISOString().slice(0, 10)
      const key = `rl:anon_listings:${ip}:${today}`
      const count = await kv.incr(key)
      if (count === 1) await kv.expire(key, 86_400)
      if (count > 5) {
        return NextResponse.json({ error: 'יותר מדי נכסים — נסה מחר' }, { status: 429 })
      }
    } catch { /* KV down — allow through */ }
  }

  // An ownerless listing has no session to authorize edits against, and its id is
  // public (it is the /p/<id> URL). The edit token is the write credential — the
  // builder keeps it in localStorage and sends it back on every save.
  const editToken = randomBytes(24).toString('hex')
  const slug = `listing-${Date.now()}`
  const listing = await createListing({
    agency_id: null,
    user_id: null,
    slug,
    edit_token: editToken,
    title: body.title ?? null,
    street: body.street ?? null,
    city: body.city ?? null,
  })
  return NextResponse.json({ listing: publicListing(listing), editToken }, { status: 201 })
}
