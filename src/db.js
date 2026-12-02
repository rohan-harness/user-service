// Postgres data access layer.
//
// This service talks to an EXTERNAL Postgres database that is NOT provisioned
// alongside the app. The connection string is supplied via DATABASE_URL.
//
// Design choice (see README): if DATABASE_URL is unset the process still boots,
// but every DB-backed route fails per-request with 503. This keeps the app
// importable/startable while making it impossible to exercise real behaviour
// without a live database.

import pg from "pg";

const { Pool } = pg;

let pool = null;

if (process.env.DATABASE_URL) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // Keep the pool small; this is a demo service.
    max: Number(process.env.PGPOOL_MAX ?? 5),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000
  });

  pool.on("error", (err) => {
    // Don't crash the process on an idle client error.
    console.error("[db] unexpected idle client error:", err.message);
  });
}

export function hasDb() {
  return pool !== null;
}

export function poolStats() {
  return { total: pool?.totalCount ?? 0, idle: pool?.idleCount ?? 0 };
}

class DatabaseUnavailableError extends Error {
  constructor() {
    super(
      "DATABASE_URL is not set — this service requires an external Postgres database."
    );
    this.name = "DatabaseUnavailableError";
    this.code = "NO_DATABASE";
  }
}

export { DatabaseUnavailableError };

/**
 * Run a parameterized query. Throws DatabaseUnavailableError if no DATABASE_URL
 * was configured, so callers can turn that into a 503.
 */
export async function query(text, params) {
  if (!pool) throw new DatabaseUnavailableError();
  return pool.query(text, params);
}

export async function closePool() {
  if (pool) await pool.end();
}
