/**
 * Header carrying the write credential for an ownerless (anonymous) listing.
 * Minted by POST /api/listings, kept in the browser's localStorage, and checked
 * by the listing write routes.
 */
export const EDIT_TOKEN_HEADER = 'x-plb-edit-token'

/** localStorage key holding the edit token for a given listing. */
export function editTokenStorageKey(listingId: string): string {
  return `plb-edit-token:${listingId}`
}

/** Read the stored edit token for a listing (browser only). */
export function getStoredEditToken(listingId: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return localStorage.getItem(editTokenStorageKey(listingId))
  } catch {
    return null
  }
}

/** Persist the edit token for a listing (browser only). */
export function storeEditToken(listingId: string, token: string): void {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(editTokenStorageKey(listingId), token)
  } catch {
    /* storage full or blocked — saving still works for the rest of this session */
  }
}

/** Request headers for a listing write, including the edit token when we hold one. */
export function editHeaders(listingId: string): Record<string, string> {
  const token = getStoredEditToken(listingId)
  return {
    'Content-Type': 'application/json',
    ...(token ? { [EDIT_TOKEN_HEADER]: token } : {}),
  }
}
