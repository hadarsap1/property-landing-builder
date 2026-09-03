import { sql, db } from '@/lib/db'
import type { Listing } from '@/lib/db/types'

type PgValue = string | number | boolean | string[] | null

/** Postgres: column referenced by the statement does not exist. */
const UNDEFINED_COLUMN = '42703'

/**
 * Columns the wizard writes that were added after the first deploys. A database
 * that missed the migration used to make every write fail — the anonymous
 * builder in particular, whose INSERT carries edit_token — so they are created
 * on demand, once per server instance.
 */
const LATE_COLUMNS = [
  'ALTER TABLE listings ADD COLUMN IF NOT EXISTS edit_token text',
  'ALTER TABLE listings ADD COLUMN IF NOT EXISTS image_alts text[]',
]

let columnsEnsured: Promise<void> | null = null

/**
 * Best-effort schema repair. Never throws: when the database user may not run
 * DDL, the write below still goes through without the missing columns.
 */
function ensureListingColumns(): Promise<void> {
  columnsEnsured ??= (async () => {
    for (const statement of LATE_COLUMNS) {
      await db.query(statement)
    }
  })().catch((err: unknown) => {
    // Retry on the next write rather than caching the failure forever.
    columnsEnsured = null
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[listings] Could not ensure late columns:', { message })
  })
  return columnsEnsured
}

/** The column name Postgres rejected, when the failure was an unknown column. */
function missingColumn(err: unknown): string | null {
  const e = err as { code?: string; message?: string }
  if (e?.code !== UNDEFINED_COLUMN) return null
  return /column "([^"]+)"/.exec(e.message ?? '')?.[1] ?? null
}

/**
 * Run a listing write, dropping any column the database does not have and
 * retrying. Losing one field (alt text, say) is worth far more than losing the
 * whole save — which is what an unhandled 42703 used to cost.
 */
async function writeWithKnownColumns(
  data: Record<string, PgValue>,
  build: (payload: Record<string, PgValue>) => { text: string; values: PgValue[] }
): Promise<Listing | undefined> {
  let payload = data
  for (let attempt = 0; attempt <= LATE_COLUMNS.length; attempt++) {
    const { text, values } = build(payload)
    try {
      const { rows } = await db.query<Listing>(text, values)
      return rows[0]
    } catch (err: unknown) {
      const column = missingColumn(err)
      if (!column || !(column in payload)) throw err
      console.warn(`[listings] Column "${column}" is missing — saving without it`)
      payload = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== column))
    }
  }
  throw new Error('listings: too many missing columns')
}

function buildInsert(table: string, data: Record<string, PgValue>) {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined)
  const cols = entries.map(([k]) => k).join(', ')
  const values = entries.map(([, v]) => v)
  const placeholders = values.map((_, i) => `$${i + 1}`).join(', ')
  return { text: `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) RETURNING *`, values }
}

function buildUpdate(table: string, id: string, data: Record<string, PgValue>) {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined)
  const sets = entries.map(([k], i) => `${k} = $${i + 1}`).join(', ')
  const values = entries.map(([, v]) => v)
  return {
    text: `UPDATE ${table} SET ${sets} WHERE id = $${values.length + 1} RETURNING *`,
    values: [...values, id],
  }
}

export async function getListingsByAgency(agencyId: string): Promise<Listing[]> {
  const { rows } = await sql<Listing>`
    SELECT * FROM listings WHERE agency_id = ${agencyId} ORDER BY created_at DESC
  `
  return rows
}

export async function getListingById(id: string): Promise<Listing | null> {
  const { rows } = await sql<Listing>`
    SELECT * FROM listings WHERE id = ${id} LIMIT 1
  `
  return rows[0] ?? null
}

export async function getListingBySlug(agencyId: string, slug: string): Promise<Listing | null> {
  const { rows } = await sql<Listing>`
    SELECT * FROM listings WHERE agency_id = ${agencyId} AND slug = ${slug} LIMIT 1
  `
  return rows[0] ?? null
}

export async function getListingsByUser(userId: string): Promise<Listing[]> {
  const { rows } = await sql<Listing>`
    SELECT * FROM listings WHERE user_id = ${userId} ORDER BY created_at DESC
  `
  return rows
}

export async function getListingByIdForUser(id: string, userId: string): Promise<Listing | null> {
  const { rows } = await sql<Listing>`
    SELECT * FROM listings WHERE id = ${id} AND user_id = ${userId} LIMIT 1
  `
  return rows[0] ?? null
}

export async function slugExistsForUser(userId: string, slug: string): Promise<boolean> {
  const { rows } = await sql`
    SELECT 1 FROM listings WHERE user_id = ${userId} AND slug = ${slug} LIMIT 1
  `
  return rows.length > 0
}

export async function generateUniqueSlugForUser(userId: string, base: string): Promise<string> {
  const clean = base
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, 60)
  let slug = clean || 'listing'
  let n = 1
  while (await slugExistsForUser(userId, slug)) {
    slug = `${clean}-${n++}`
  }
  return slug
}

export async function createListing(data: {
  agency_id?: string | null
  user_id?: string | null
  agent_id?: string | null
  slug: string
  [key: string]: PgValue | undefined
}): Promise<Listing> {
  await ensureListingColumns()
  const row = await writeWithKnownColumns(data as Record<string, PgValue>, (payload) =>
    buildInsert('listings', payload)
  )
  if (!row) throw new Error('listings: insert returned no row')
  return row
}

export async function updateListing(
  id: string,
  data: Record<string, PgValue>
): Promise<Listing | null> {
  if (Object.keys(data).length === 0) return getListingById(id)
  await ensureListingColumns()
  const row = await writeWithKnownColumns(data, (payload) =>
    Object.keys(payload).length === 0
      ? { text: 'SELECT * FROM listings WHERE id = $1', values: [id] }
      : buildUpdate('listings', id, payload)
  )
  return row ?? null
}

export async function deleteListing(id: string): Promise<void> {
  await sql`DELETE FROM listings WHERE id = ${id}`
}

export async function slugExists(agencyId: string, slug: string): Promise<boolean> {
  const { rows } = await sql`
    SELECT 1 FROM listings WHERE agency_id = ${agencyId} AND slug = ${slug} LIMIT 1
  `
  return rows.length > 0
}

export async function generateUniqueSlug(agencyId: string, base: string): Promise<string> {
  const clean = base
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, 60)
  let slug = clean || 'listing'
  let n = 1
  while (await slugExists(agencyId, slug)) {
    slug = `${clean}-${n++}`
  }
  return slug
}
