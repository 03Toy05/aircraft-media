import fs from "node:fs";
import path from "node:path";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export { schema };

const MIGRATIONS = path.resolve(process.cwd(), "drizzle");

/** Fresh in-memory database with all migrations applied. Used by tests. */
export async function createMemoryDb(): Promise<Db> {
  const client = new PGlite();
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as Db;
}

// Render logs: incoming Postgres socket bytes per process, including protocol overhead.
// Diagnostic only. Neon remains authoritative for monthly allowance and cross-instance totals.
export function trackDbTransfer(pool: Pool) {
  const seen = new WeakMap<object, number>();
  let bytes = 0, leases = 0, last = Date.now();
  pool.on("release", (_error, client) => {
    const socket = (client as unknown as { connection?: { stream?: { bytesRead?: number } } }).connection?.stream;
    const n = socket?.bytesRead;
    if (!socket || typeof n !== "number") return;
    const delta = Math.max(0, n - (seen.get(socket) ?? 0));
    seen.set(socket, n);
    bytes += delta;
    leases++;
    const now = Date.now();
    if (now - last >= 300000 || bytes >= 5_000_000) {
      console.info("db_transfer", JSON.stringify({ bytes, leases, elapsedMs: now - last }));
      last = now;
      bytes = leases = 0;
    }
  });
}

const g = globalThis as unknown as { __aircraftDb?: Promise<Db> };

/**
 * Application database. DATABASE_URL => PostgreSQL (Render).
 * Otherwise an embedded PGlite persisted under .data/pglite for local development.
 */
export function getDb(): Promise<Db> {
  if (!g.__aircraftDb) {
    g.__aircraftDb = (async () => {
      if (process.env.DATABASE_URL) {
        const pool = new Pool({ connectionString: process.env.DATABASE_URL });
        trackDbTransfer(pool);
        const db = drizzlePg(pool, { schema });
        // A temporary quota or network failure must not poison the process forever.
        try { await migratePg(db, { migrationsFolder: MIGRATIONS }); }
        catch (error) { await pool.end().catch(() => {}); throw error; }
        return db as unknown as Db;
      }
      const dataDir = path.resolve(process.cwd(), ".data/pglite");
      fs.mkdirSync(path.dirname(dataDir), { recursive: true }); // PGlite only creates the last path segment
      const client = new PGlite(dataDir);
      const db = drizzlePglite(client, { schema });
      await migratePglite(db, { migrationsFolder: MIGRATIONS });
      return db as unknown as Db;
    })().catch(error => { g.__aircraftDb = undefined; throw error; });
  }
  return g.__aircraftDb;
}
