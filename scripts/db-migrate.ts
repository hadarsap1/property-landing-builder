/**
 * Bring the database up to date: apply schema.sql, then every file in
 * lib/db/migrations that has not run yet.
 *
 * Runs automatically before `npm run build` (see the "prebuild" script), so a
 * deploy never lands code that needs a column the database does not have. Safe
 * to run by hand too: `npm run db:migrate`.
 *
 * Requires POSTGRES_URL_NON_POOLING (or POSTGRES_URL). With neither set — a
 * local build with no database — it skips instead of failing.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { createClient } from '@vercel/postgres'

const MIGRATIONS_DIR = join(process.cwd(), 'lib', 'db', 'migrations')
const SCHEMA_PATH = join(process.cwd(), 'lib', 'db', 'schema.sql')

const LEDGER = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   text PRIMARY KEY,
    applied_at timestamp NOT NULL DEFAULT now()
  )
`

/**
 * Split a SQL file into statements on semicolons that actually terminate one.
 * Semicolons inside string literals, dollar-quoted bodies (function bodies) and
 * comments are part of the statement, not separators.
 */
export function splitStatements(sql: string): string[] {
  const statements: string[] = []
  let current = ''
  let i = 0

  while (i < sql.length) {
    const rest = sql.slice(i)

    // Line comment
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', i)
      const stop = end === -1 ? sql.length : end
      current += sql.slice(i, stop)
      i = stop
      continue
    }

    // Block comment
    if (rest.startsWith('/*')) {
      const end = sql.indexOf('*/', i + 2)
      const stop = end === -1 ? sql.length : end + 2
      current += sql.slice(i, stop)
      i = stop
      continue
    }

    // Single-quoted string ('' escapes a quote)
    if (sql[i] === "'") {
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue }
        if (sql[j] === "'") { j += 1; break }
        j += 1
      }
      current += sql.slice(i, j)
      i = j
      continue
    }

    // Double-quoted identifier
    if (sql[i] === '"') {
      const end = sql.indexOf('"', i + 1)
      const stop = end === -1 ? sql.length : end + 1
      current += sql.slice(i, stop)
      i = stop
      continue
    }

    // Dollar-quoted body: $$ ... $$ or $tag$ ... $tag$
    const dollar = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest)
    if (dollar) {
      const tag = dollar[0]
      const end = sql.indexOf(tag, i + tag.length)
      const stop = end === -1 ? sql.length : end + tag.length
      current += sql.slice(i, stop)
      i = stop
      continue
    }

    if (sql[i] === ';') {
      statements.push(current)
      current = ''
      i += 1
      continue
    }

    current += sql[i]
    i += 1
  }

  statements.push(current)
  return statements.map((s) => s.trim()).filter(Boolean)
}

function connectionString(): string | undefined {
  return process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL || undefined
}

async function migrate(): Promise<void> {
  const conn = connectionString()
  if (!conn) {
    // On Vercel the database is always configured, so a missing URL means the
    // build would ship code needing columns the database does not have — which
    // is exactly how anonymous saving broke. Fail here instead of at runtime.
    if (process.env.VERCEL) {
      throw new Error(
        'No POSTGRES_URL/POSTGRES_URL_NON_POOLING in the build environment. ' +
          'Add it to the project (all environments) so migrations run before deploy.'
      )
    }
    console.warn('[db-migrate] No POSTGRES_URL configured — skipping migrations.')
    return
  }

  const client = createClient({ connectionString: conn })
  await client.connect()

  try {
    await client.query(LEDGER)

    // Base schema: idempotent (CREATE ... IF NOT EXISTS), so it runs every time
    // and picks up newly added tables and indexes.
    const schemaStatements = splitStatements(readFileSync(SCHEMA_PATH, 'utf-8'))
    console.log(`[db-migrate] schema.sql — ${schemaStatements.length} statements`)
    for (const statement of schemaStatements) {
      await client.query(statement)
    }

    // Numbered migrations: altering existing tables, so each runs once.
    const { rows } = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations'
    )
    const applied = new Set(rows.map((r) => r.filename))

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`[db-migrate] ${file} — already applied`)
        continue
      }
      console.log(`[db-migrate] ${file} — applying`)
      for (const statement of splitStatements(readFileSync(join(MIGRATIONS_DIR, file), 'utf-8'))) {
        await client.query(statement)
      }
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
    }

    console.log('[db-migrate] Database is up to date.')
  } finally {
    await client.end()
  }
}

migrate().catch((err: unknown) => {
  console.error('[db-migrate] Migration failed:', err)
  process.exit(1)
})
