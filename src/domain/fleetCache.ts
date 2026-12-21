import { and, asc, eq, inArray } from "drizzle-orm";
import { aircraftInformationVersions as info, aircraftTypes, organisations } from "@/db/schema";
import { orgAliasesFor } from "@/domain/directory";
import { fleetRows } from "@/domain/catalogue";
import { tidyExistingPlaces } from "@/domain/directory";
import { getLineups } from "@/domain/media";
import type { Db } from "@/db/client";
import { sql } from "drizzle-orm";

async function loadFleet(db: Db, tenantId: string) {
  const orgRows = await db.select().from(organisations).where(eq(organisations.tenantId, tenantId)).orderBy(asc(organisations.canonicalName));
  // Each operator with its other names ("VJ"), so the search finds them too.
  const ownAliases = await orgAliasesFor(db, tenantId);
  const orgs = orgRows.map((o) => ({ ...o, aliases: ownAliases.filter((a) => a.organisationId === o.id).map((a) => a.alias) }));
  const types = await db.select().from(aircraftTypes).where(eq(aircraftTypes.tenantId, tenantId)).orderBy(asc(aircraftTypes.model));
  const rows = await fleetRows(db, tenantId);
  const facts = await db.select({ id: info.aircraftId, yom: info.yom, yor: info.yor, capacity: info.capacity, wifi: info.wifiStatus })
    .from(info).where(and(eq(info.isCurrent, true), inArray(info.aircraftId, rows.map(r => r.aircraftId))));
  // Retain only the most recent filtered set. Never load hidden rows just to fill the cache.
  const fetchDetails = (visible: typeof rows) => Promise.all([getLineups(db, visible),
    db.select({ id: info.aircraftId, notes: info.notes }).from(info)
      .where(and(eq(info.isCurrent, true), inArray(info.aircraftId, visible.map(r => r.aircraftId))))]);
  let last: { key: string; result: ReturnType<typeof fetchDetails> } | undefined;
  function loadDetails(visible: typeof rows) {
    const key = visible.map(r => r.aircraftId).sort().join(",");
    if (last?.key === key) return last.result;
    const result = fetchDetails(visible);
    last = { key, result };
    result.catch(() => { if (last?.result === result) last = undefined; });
    return result;
  }
  return { orgs, rows, types, facts, loadDetails };
}

type Snapshot = Awaited<ReturnType<typeof loadFleet>>;
type Entry = { revision: string; expires: number; data: Promise<Snapshot> };
const caches = new WeakMap<Db, Map<string, Entry>>();

// Cache only tenant-owned catalogue data. Access checks and library scope always run live.
export async function fleetSnapshot(db: Db, tenantId: string, readOnly: boolean) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, cache = new Map());
  const key = tenantId + (readOnly ? ":read" : ":edit");
  // Compute a single change stamp in Postgres. Include IDs and row versions for
  // replacements, deletions and edits that leave updated_at unchanged.
  const [{ revision }] = await db.select({ revision: sql<string>`concat_ws(':',
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from aircraft x where x.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from aircraft_types x where x.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from organisations x where x.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from organisation_aliases x join organisations o on o.id=x.organisation_id where o.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from organisation_aircraft_relationships x join aircraft a on a.id=x.aircraft_id where a.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from aircraft_registrations x join aircraft a on a.id=x.aircraft_id where a.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from aircraft_bases x join aircraft a on a.id=x.aircraft_id where a.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from aircraft_information_versions x join aircraft a on a.id=x.aircraft_id where a.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from aircraft_media x where x.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from media_content_versions x join aircraft_media m on m.id=x.aircraft_media_id where m.tenant_id=${tenantId}),
    (select md5(string_agg(x.id::text || '/' || x.xmin::text, ',' order by x.id)) from media_associations x join aircraft_media m on m.id=x.aircraft_media_id where m.tenant_id=${tenantId})
  )` }).from(sql`(values(1)) as singleton(n)`);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now() && hit.revision === revision) return hit.data;
  const data = (async () => {
    if (!readOnly) await tidyExistingPlaces(db, tenantId);
    return loadFleet(db, tenantId);
  })();
  const entry = { revision, data, expires: Date.now() + 60000 };
  if (cache.size >= 16) cache.delete(cache.keys().next().value!);
  cache.set(key, entry);
  try { return await data; }
  catch (error) {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  }
}
