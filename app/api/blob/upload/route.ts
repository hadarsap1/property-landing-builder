import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { imageExtension, putImage, validateImageUpload } from '@/lib/blob/images'

const ANON_UPLOADS_PER_DAY = 60 // ~6 listings' worth of photos per IP

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function isAnonUploadRateLimited(ip: string): Promise<boolean> {
  if (!process.env.KV_URL) return false
  try {
    const { kv } = await import('@vercel/kv')
    const today = new Date().toISOString().slice(0, 10)
    const key = `rl:anon_uploads:${ip}:${today}`
    const count = await kv.incr(key)
    if (count === 1) await kv.expire(key, 86_400)
    return count > ANON_UPLOADS_PER_DAY
  } catch {
    return false
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await auth()
  const agencyId = session?.user?.agencyId
  const personalUserId = session?.user?.personalUserId

  // Anonymous visitors build listings too (see POST /api/listings), so uploads
  // are open to them — rate-limited by IP instead of by session.
  let folder: string
  if (agencyId) {
    folder = `listings/${agencyId}`
  } else if (personalUserId) {
    folder = `users/${personalUserId}`
  } else {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
    if (await isAnonUploadRateLimited(ip)) {
      return NextResponse.json(
        { error: 'הגעת למגבלה היומית להעלאת תמונות — נסה שוב מחר או הירשם בחינם' },
        { status: 429 }
      )
    }
    const listingId = req.nextUrl.searchParams.get('listingId')
    folder = `anonymous/${listingId && UUID_RE.test(listingId) ? listingId : 'misc'}`
  }

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json({ error: 'אחסון התמונות אינו מוגדר' }, { status: 503 })
  }

  const formData = await req.formData()
  const validated = validateImageUpload(formData.get('file') as File | null)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: validated.status })
  }
  const { file } = validated

  const pathname = `${folder}/${Date.now()}.${imageExtension(file.type)}`

  try {
    return NextResponse.json({ url: await putImage(pathname, file) }, { status: 201 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[blob/upload] Upload failed:', { message })
    return NextResponse.json({ error: 'העלאת התמונה נכשלה' }, { status: 502 })
  }
}
