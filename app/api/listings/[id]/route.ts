import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import {
  getListingById,
  updateListing,
  deleteListing,
} from '@/lib/db/queries/listings'
import type { Listing } from '@/lib/db/types'
import type { Session } from 'next-auth'
import { EDIT_TOKEN_HEADER } from '@/lib/listings/edit-token'
import { publicListing } from '@/lib/listings/adapt'

type RouteContext = { params: Promise<{ id: string }> }

function isOwner(listing: Listing, session: Session | null): boolean {
  const user = session?.user as { agencyId?: string; personalUserId?: string } | undefined
  if (user?.agencyId && listing.agency_id === user.agencyId) return true
  if (user?.personalUserId && listing.user_id === user.personalUserId) return true
  return false
}

/** Reading an ownerless listing is public — its content is served at /p/<id> anyway. */
function canRead(listing: Listing, session: Session | null): boolean {
  if (isOwner(listing, session)) return true
  return !listing.agency_id && !listing.user_id
}

/**
 * Writing an ownerless listing (anonymous builder autosave) requires the edit
 * token minted when it was created — the listing id alone is not a credential,
 * since it is part of the public landing-page URL.
 */
function canWrite(listing: Listing, session: Session | null, req: NextRequest): boolean {
  if (isOwner(listing, session)) return true
  if (listing.agency_id || listing.user_id) return false
  // Listings created before edit tokens existed have none to check against.
  if (!listing.edit_token) return true
  return req.headers.get(EDIT_TOKEN_HEADER) === listing.edit_token
}

export async function GET(_req: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const { id } = await params
  const session = await auth()

  const listing = await getListingById(id)
  if (!listing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!canRead(listing, session)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return NextResponse.json({ listing: publicListing(listing) })
}

export async function PATCH(req: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const { id } = await params
  const session = await auth()

  const existing = await getListingById(id)
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!canWrite(existing, session, req)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Allowlist: only known listing columns may be written — prevents column-name injection
  // into the buildUpdate SQL string interpolation
  const WRITABLE_FIELDS = new Set([
    'listing_type', 'furniture',
    'title', 'street', 'city', 'neighborhood', 'price', 'price_on_request',
    'built_area', 'outdoor_area', 'rooms', 'floor', 'total_floors',
    'parking_spots', 'parking_covered', 'has_storage', 'has_saferoom',
    'has_elevator', 'air_directions', 'build_year', 'renovation_year', 'bathrooms',
    'raw_description', 'ai_title', 'ai_tagline', 'ai_story', 'ai_highlights',
    'hero_image_url', 'image_urls', 'image_alts', 'video_url', 'gallery_type', 'carousel_speed',
    'show_map', 'map_query_override', 'template_id', 'accent_color', 'font_style',
    'section_order', 'hidden_sections', 'seller_name', 'seller_phone', 'seller_whatsapp',
    'open_house_date', 'open_house_end', 'status', 'slug',
  ])
  let raw: Record<string, unknown>
  try {
    raw = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const data = Object.fromEntries(
    Object.entries(raw).filter(([k]) => WRITABLE_FIELDS.has(k))
  ) as Record<string, string | number | boolean | string[] | null>

  const updated = await updateListing(id, data)
  if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ listing: publicListing(updated) })
}

export async function DELETE(req: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const { id } = await params
  const session = await auth()

  const existing = await getListingById(id)
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!canWrite(existing, session, req)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await deleteListing(id)
  return new NextResponse(null, { status: 204 })
}
