import { NextRequest, NextResponse } from 'next/server'
import { getValidSellerToken } from '@/lib/db/queries/seller-tokens'
import { imageExtension, putImage, validateImageUpload } from '@/lib/blob/images'

async function isTokenUploadRateLimited(tokenId: string): Promise<boolean> {
  if (!process.env.KV_URL) return false
  try {
    const { kv } = await import('@vercel/kv')
    const today = new Date().toISOString().slice(0, 10)
    const key = `rl:seller_uploads:${tokenId}:${today}`
    const count = await kv.incr(key)
    if (count === 1) await kv.expire(key, 86_400)
    return count > 20 // 20 uploads per seller token per day
  } catch {
    return false
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const token = req.nextUrl.searchParams.get('token')
  if (!token) {
    return NextResponse.json({ error: 'Missing token' }, { status: 401 })
  }

  const sellerToken = await getValidSellerToken(token)
  if (!sellerToken) {
    return NextResponse.json({ error: 'Token invalid or expired' }, { status: 401 })
  }

  if (await isTokenUploadRateLimited(sellerToken.id)) {
    return NextResponse.json({ error: 'הגעת למגבלה היומית להעלאת תמונות' }, { status: 429 })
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

  const pathname = `seller-uploads/${sellerToken.listing_id}/${Date.now()}.${imageExtension(file.type)}`

  try {
    return NextResponse.json({ url: await putImage(pathname, file) }, { status: 201 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[blob/upload-public] Upload failed:', { message })
    return NextResponse.json({ error: 'העלאת התמונה נכשלה' }, { status: 502 })
  }
}
