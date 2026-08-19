import { put } from '@vercel/blob'

export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MB

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

/** Upload deadline. The SDK retries up to 10 times on its own, which can leave
 *  the uploader spinning for minutes when the Blob API is degraded. */
const UPLOAD_TIMEOUT_MS = 25_000

export function imageExtension(type: string): string {
  return MIME_EXT[type] ?? 'jpg'
}

/** Validate an uploaded image, returning the HTTP error to send when invalid. */
export function validateImageUpload(
  file: File | null
): { ok: true; file: File } | { ok: false; status: number; error: string } {
  if (!file) return { ok: false, status: 400, error: 'No file provided' }
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return { ok: false, status: 415, error: 'Only JPEG, PNG, WebP and GIF are allowed' }
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'File too large (max 5 MB)' }
  }
  return { ok: true, file }
}

/**
 * Store an image and return its public URL. Rejects — rather than hanging — when
 * Blob storage is unreachable, so the caller can hand the browser a retryable error.
 */
export async function putImage(pathname: string, file: File): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS)
  try {
    const blob = await Promise.race([
      put(pathname, file, {
        access: 'public',
        contentType: file.type,
        // Parallel uploads land in the same millisecond, and Blob rejects a
        // repeated pathname instead of overwriting it.
        addRandomSuffix: true,
        abortSignal: controller.signal,
      }),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Blob upload timed out')), UPLOAD_TIMEOUT_MS)
      }),
    ])
    return blob.url
  } finally {
    clearTimeout(timer)
  }
}
