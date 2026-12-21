import { and, asc, eq, inArray, like, or, sql } from "drizzle-orm";
import {
  aircraft,
  aircraftBases,
  aircraftMedia,
  aircraftRegistrations,
  aircraftTypes,
  mediaAssociations,
  mediaContentVersions,
  organisationAircraftRelationships,
  organisationAliases,
  organisations,
} from "../db/schema";
import { normalizeKey as nk } from "./constants";
import type { Db } from "../db/client";
import { resolveAircraftTypes, resolveOrganisations } from "./directory";
import { stillUnavailable } from "./media";
import { CLASSIFICATIONS, REQUIRED_CLASSES, normalizeKey, normalizeRegistration, type Classification } from "./constants";

export const AVAILABILITY_STATUSES = [
  "actual_available",
  "representative_available",
  "partial",
  "processing",
  "needs_review",
  "missing",
  "unavailable",
] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export interface ClassCell {
  actual: number;
  representative: number;
  pending: number; // awaiting review, attributed to this aircraft/type
  status: "actual_available" | "representative_available" | "needs_review" | "processing" | "unavailable" | "missing";
}

export interface CatalogueRow {
  aircraftId: string;
  aircraftTypeId: string;
  operatorId: string | null;
  operator: string | null;
  aircraft: string;
  tail: string | null;
  base: string | null;
  floating: boolean;
  cells: Record<Classification, ClassCell>;
  status: AvailabilityStatus;
  lastApproved: Date | null;
}

export interface CatalogueFilters {
  operatorId?: string;
  aircraftTypeId?: string;
  tail?: string;
  base?: string;
  floatingOnly?: boolean;
  /** only aircraft that have approved media of this kind */
  mediaKind?: "actual" | "representative";
  /** only aircraft with no approved available media in this classification */
  missingClass?: Classification;
  status?: AvailabilityStatus;
  /** free-text search over operator (incl. aliases), type (incl. aliases), tail and base */
  q?: string;
  aircraftIds?: string[];
}

/**
 * Derived catalogue: computed on read from organisations, aircraft relationships and media.
 * There is no separate manual availability list. "Available" means approved + active + not restricted
 * + content not flagged unavailable.
 */
export async function getCatalogue(db: Db, tenantId: string, filters: CatalogueFilters = {}): Promise<CatalogueRow[]> {
  const rel = organisationAircraftRelationships;
  const selected = filters.aircraftIds || filters.operatorId || filters.aircraftTypeId || filters.tail;
  const acs = await db
    .select({ a: { id: aircraft.id }, t: { id: aircraftTypes.id, manufacturer: aircraftTypes.manufacturer, model: aircraftTypes.model } })
    .from(aircraft)
    .innerJoin(aircraftTypes, eq(aircraftTypes.id, aircraft.aircraftTypeId))
    .where(and(eq(aircraft.tenantId, tenantId), eq(aircraft.active, true),
      filters.aircraftIds ? inArray(aircraft.id, filters.aircraftIds) : undefined,
      filters.aircraftTypeId ? eq(aircraft.aircraftTypeId, filters.aircraftTypeId) : undefined,
      filters.operatorId ? inArray(aircraft.id, db.select({ id: rel.aircraftId }).from(rel)
        .where(and(eq(rel.organisationId, filters.operatorId), eq(rel.role, "operator"), eq(rel.active, true)))) : undefined,
      filters.tail ? inArray(aircraft.id, db.select({ id: aircraftRegistrations.aircraftId }).from(aircraftRegistrations)
        .where(and(eq(aircraftRegistrations.isCurrent, true), like(aircraftRegistrations.normalizedRegistration, `%${normalizeRegistration(filters.tail)}%`)))) : undefined));
  if (!acs.length) return [];
  const ids = acs.map(x => x.a.id);
  const types = [...new Set(acs.map(x => x.t.id))];
  const regs = await db.select({ aircraftId: aircraftRegistrations.aircraftId, registration: aircraftRegistrations.registration })
    .from(aircraftRegistrations).where(and(inArray(aircraftRegistrations.aircraftId, ids), eq(aircraftRegistrations.isCurrent, true)));
  const bases = await db.select({ aircraftId: aircraftBases.aircraftId, mode: aircraftBases.mode, location: aircraftBases.location, displayOrder: aircraftBases.displayOrder })
    .from(aircraftBases).where(and(inArray(aircraftBases.aircraftId, ids), eq(aircraftBases.active, true)));
  const ops = await db.select({ aircraftId: rel.aircraftId, orgId: organisations.id, name: organisations.canonicalName })
    .from(rel).innerJoin(organisations, eq(organisations.id, rel.organisationId))
    .where(and(eq(organisations.tenantId, tenantId), eq(rel.role, "operator"), eq(rel.active, true), inArray(rel.aircraftId, ids)));

  // Only the fields the counts need: loading whole rows for every photo was most of the time on a big workspace.
  const media = await db
    .select({
      m: { primaryClassification: aircraftMedia.primaryClassification, reviewState: aircraftMedia.reviewState, rightsStatus: aircraftMedia.rightsStatus, updatedAt: aircraftMedia.updatedAt },
      a: { aircraftId: mediaAssociations.aircraftId, aircraftTypeId: mediaAssociations.aircraftTypeId, associationStatus: mediaAssociations.associationStatus },
      cv: { id: mediaContentVersions.id, unavailableAt: mediaContentVersions.unavailableAt },
    })
    .from(aircraftMedia)
    .innerJoin(mediaAssociations, and(eq(mediaAssociations.aircraftMediaId, aircraftMedia.id), eq(mediaAssociations.active, true)))
    .leftJoin(mediaContentVersions, eq(mediaContentVersions.id, aircraftMedia.currentContentVersionId))
    .where(and(eq(aircraftMedia.tenantId, tenantId), eq(aircraftMedia.lifecycleState, "active"),
      selected ? or(inArray(mediaAssociations.aircraftId, ids), inArray(mediaAssociations.aircraftTypeId, types)) : undefined));

  // Grouped once by aircraft (and by type for representative photos), so the work grows with the data, not with
  // aircraft × photos: 2,000 aircraft took 3 seconds the other way.
  const group = <T, K>(list: T[], keyOf: (x: T) => K | null | undefined) => {
    const m = new Map<K, T[]>();
    for (const x of list) { const k = keyOf(x); if (k == null) continue; const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); }
    return m;
  };
  const regBy = new Map(regs.map((r) => [r.aircraftId, r]));
  const basesBy = group(bases, (b) => b.aircraftId);
  const opBy = new Map<string, (typeof ops)[number]>();
  for (const o of ops) if (!opBy.has(o.aircraftId)) opBy.set(o.aircraftId, o);
  const mediaByAircraft = group(media, (x) => (x.a.associationStatus === "actual_aircraft" ? x.a.aircraftId : null));
  const mediaByType = group(media, (x) => (x.a.associationStatus === "representative_type" ? x.a.aircraftTypeId : null));

  const rows: CatalogueRow[] = [];
  for (const { a, t } of acs) {
    const reg = regBy.get(a.id);
    const myBases = [...(basesBy.get(a.id) ?? [])].sort((x, y) => x.displayOrder - y.displayOrder);
    const op = opBy.get(a.id);

    const cells = Object.fromEntries(
      CLASSIFICATIONS.map((c) => [c, { actual: 0, representative: 0, pending: 0, status: "missing" } as ClassCell]),
    ) as Record<Classification, ClassCell>;
    const unavailable = new Set<Classification>();
    const processing = new Set<Classification>();
    let lastApproved: Date | null = null;

    for (const { m, a: assoc, cv } of [...(mediaByAircraft.get(a.id) ?? []), ...(mediaByType.get(t.id) ?? [])]) {
      const mine = assoc.aircraftId === a.id;
      const ofType = assoc.associationStatus === "representative_type" && assoc.aircraftTypeId === t.id;
      if (!(mine && assoc.associationStatus === "actual_aircraft") && !ofType) continue;
      const cell = cells[m.primaryClassification];
      if (m.reviewState === "approved") {
        if (m.rightsStatus === "restricted") continue;
        if (!cv?.id || stillUnavailable(cv)) {
          unavailable.add(m.primaryClassification);
          continue;
        }
        if (mine) cell.actual++;
        else cell.representative++;
        if (!lastApproved || m.updatedAt > lastApproved) lastApproved = m.updatedAt;
      } else if (m.reviewState === "needs_review") {
        cell.pending++;
      } else if (m.reviewState === "received" || m.reviewState === "processing") {
        processing.add(m.primaryClassification);
      }
    }
    for (const c of CLASSIFICATIONS) {
      const cell = cells[c];
      cell.status = cell.actual > 0
        ? "actual_available"
        : cell.representative > 0
          ? "representative_available"
          : unavailable.has(c)
            ? "unavailable"
            : cell.pending > 0
              ? "needs_review"
              : processing.has(c)
                ? "processing"
                : "missing";
    }

    const hasActual = (c: Classification) => cells[c].actual > 0;
    const hasAny = (c: Classification) => cells[c].actual > 0 || cells[c].representative > 0;
    const anyAvailable = CLASSIFICATIONS.some(hasAny);
    let status: AvailabilityStatus;
    if (REQUIRED_CLASSES.every(hasActual)) status = "actual_available";
    else if (!CLASSIFICATIONS.some(hasActual) && REQUIRED_CLASSES.every(hasAny)) status = "representative_available";
    else if (anyAvailable) status = "partial";
    else if (unavailable.size > 0) status = "unavailable";
    else if (CLASSIFICATIONS.some((c) => cells[c].pending > 0)) status = "needs_review";
    else if (processing.size > 0) status = "processing";
    else status = "missing";

    rows.push({
      aircraftId: a.id,
      aircraftTypeId: t.id,
      operatorId: op?.orgId ?? null,
      operator: op?.name ?? null,
      aircraft: `${t.manufacturer} ${t.model}`,
      tail: reg?.registration ?? null,
      base: myBases.length === 0 ? null : myBases[0].mode === "floating" ? "Floating" : myBases.map((b) => b.location).join(" / "),
      floating: myBases[0]?.mode === "floating",
      cells,
      status,
      lastApproved,
    });
  }

  const qn = filters.q ? normalizeKey(filters.q) : "";
  const qOps = new Set(filters.q ? (await resolveOrganisations(db, tenantId, filters.q)).map((o) => o.id) : []);
  const qTypes = new Set(filters.q ? (await resolveAircraftTypes(db, tenantId, filters.q)).map((t) => t.id) : []);

  return rows
    .filter((r) => {
      if (qn) {
        const hay = normalizeKey(`${r.operator ?? ""} ${r.aircraft} ${r.tail ?? ""} ${r.base ?? ""}`);
        const hit = hay.includes(qn) || (r.operatorId && qOps.has(r.operatorId)) || qTypes.has(r.aircraftTypeId);
        if (!hit) return false;
      }
      if (filters.operatorId && r.operatorId !== filters.operatorId) return false;
      if (filters.aircraftTypeId && r.aircraftTypeId !== filters.aircraftTypeId) return false;
      if (filters.tail && !(r.tail && normalizeRegistration(r.tail).includes(normalizeRegistration(filters.tail)))) return false;
      if (filters.base && !(r.base && normalizeKey(r.base).includes(normalizeKey(filters.base)))) return false;
      if (filters.floatingOnly && !r.floating) return false;
      if (filters.mediaKind === "actual" && !CLASSIFICATIONS.some((c) => r.cells[c].actual > 0)) return false;
      if (filters.mediaKind === "representative" && !CLASSIFICATIONS.some((c) => r.cells[c].representative > 0)) return false;
      if (filters.missingClass) {
        const cell = r.cells[filters.missingClass];
        if (cell.actual + cell.representative > 0) return false;
      }
      if (filters.status && r.status !== filters.status) return false;
      return true;
    })
    .sort((x, y) => (x.operator ?? "").localeCompare(y.operator ?? "") || (x.tail ?? "").localeCompare(y.tail ?? ""));
}

/**
 * Other names of operators ("VJ" for Vista Jet), keyed by the operator's normalised name. Keyed by name, not id, so a
 * broker's own short name also finds a library aircraft whose operator has the same name.
 */
export async function operatorAliasesByName(db: Db, tenantIds: string[]): Promise<Map<string, string[]>> {
  const rows = await db.select({ alias: organisationAliases.alias, name: organisations.canonicalName }).from(organisationAliases)
    .innerJoin(organisations, eq(organisations.id, organisationAliases.organisationId)).where(inArray(organisations.tenantId, tenantIds));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(nk(r.name), [...(out.get(nk(r.name)) ?? []), r.alias]);
  return out;
}

export interface AircraftName { aircraftId: string; aircraftTypeId: string; aircraft: string; tail: string | null; operatorId: string | null; operator: string | null }

/**
 * Just the names of a workspace's aircraft (type, tail, operator): what Toy needs to find "Tag G650ER". Three small
 * queries and no photos, so it stays quick as a workspace grows; getCatalogue also counts every photo.
 */
export async function getAircraftNames(db: Db, tenantId: string, ids?: string[]): Promise<AircraftName[]> {
  if (ids && !ids.length) return [];
  const rel = organisationAircraftRelationships;
  const acs = await db.select({ aircraftId: aircraft.id, aircraftTypeId: aircraftTypes.id,
    make: aircraftTypes.manufacturer, model: aircraftTypes.model, tail: aircraftRegistrations.registration,
    operatorId: organisations.id, operator: organisations.canonicalName })
    .from(aircraft).innerJoin(aircraftTypes, eq(aircraftTypes.id, aircraft.aircraftTypeId))
    .leftJoin(aircraftRegistrations, and(eq(aircraftRegistrations.aircraftId, aircraft.id), eq(aircraftRegistrations.isCurrent, true)))
    .leftJoin(rel, and(eq(rel.aircraftId, aircraft.id), eq(rel.role, "operator"), eq(rel.active, true)))
    .leftJoin(organisations, and(eq(organisations.id, rel.organisationId), eq(organisations.tenantId, tenantId)))
    .where(and(eq(aircraft.tenantId, tenantId), eq(aircraft.active, true), ids ? inArray(aircraft.id, ids) : undefined));
  return [...new Map(acs.map(({ make, model, ...a }) => [a.aircraftId, { ...a, aircraft: `${make} ${model}` }])).values()]
    .sort((a,b) => (a.operator ?? "").localeCompare(b.operator ?? "") || (a.tail ?? "").localeCompare(b.tail ?? ""));
}

// Only public directory fields. Access decisions, contact details and photos are always read live.
// A single bounded entry per database, replaced on any library change or after a minute.
async function readDirectory(db: Db, tenantId: string) {
  const [operators, aliases, names] = await Promise.all([
    db.select({ id: organisations.id, canonicalName: organisations.canonicalName, region: organisations.region, base: organisations.base })
      .from(organisations).where(and(eq(organisations.tenantId, tenantId), eq(organisations.active, true))).orderBy(asc(organisations.canonicalName)),
    db.select({ organisationId: organisationAliases.organisationId, alias: organisationAliases.alias })
      .from(organisationAliases).innerJoin(organisations, eq(organisations.id, organisationAliases.organisationId))
      .where(eq(organisations.tenantId, tenantId)).orderBy(asc(organisationAliases.createdAt)),
    getAircraftNames(db, tenantId),
  ]);
  return { operators, aliases, names };
}

const directoryCache = new WeakMap<Db, { tenantId: string; stamp: string; expires: number; value: ReturnType<typeof readDirectory> }>();
export async function directoryIndex(db: Db, tenantId: string) {
  // xmin changes even when an edit does not touch updated_at. Aggregate inside Postgres.
  const [revision] = await db.select({ stamp: sql<string>`concat_ws(':',
    (select md5(string_agg(xmin::text,',' order by id)) from ${aircraft} where tenant_id=${tenantId}),
    (select md5(string_agg(xmin::text,',' order by id)) from ${aircraftTypes} where tenant_id=${tenantId}),
    (select md5(string_agg(xmin::text,',' order by id)) from ${organisations} where tenant_id=${tenantId}),
    (select md5(string_agg(x.xmin::text,',' order by x.id)) from ${organisationAliases} x join ${organisations} o on o.id=x.organisation_id where o.tenant_id=${tenantId}),
    (select md5(string_agg(x.xmin::text,',' order by x.id)) from ${aircraftRegistrations} x join ${aircraft} a on a.id=x.aircraft_id where a.tenant_id=${tenantId}),
    (select md5(string_agg(x.xmin::text,',' order by x.id)) from ${organisationAircraftRelationships} x join ${aircraft} a on a.id=x.aircraft_id where a.tenant_id=${tenantId})
  )` }).from(sql`(values(1)) as singleton(n)`);
  const hit = directoryCache.get(db);
  if (hit && hit.tenantId === tenantId && hit.stamp === revision.stamp && hit.expires > Date.now()) return hit.value;
  const value = readDirectory(db, tenantId);
  directoryCache.set(db, { tenantId, stamp: revision.stamp, expires: Date.now() + 60_000, value });
  try { return await value; }
  catch (err) {
    if (directoryCache.get(db)?.value === value) directoryCache.delete(db);
    throw err;
  }
}

// Search needs names and bases. Fetch photos and private details only for results.
export type FleetRow = AircraftName & { base: string | null };
export async function fleetRows(db: Db, tenantId: string): Promise<FleetRow[]> {
  const [names, bases] = await Promise.all([
    getAircraftNames(db, tenantId),
    db.select({ id: aircraftBases.aircraftId, location: aircraftBases.location, mode: aircraftBases.mode })
      .from(aircraftBases).innerJoin(aircraft, eq(aircraft.id, aircraftBases.aircraftId))
      .where(and(eq(aircraft.tenantId, tenantId), eq(aircraft.active, true), eq(aircraftBases.active, true)))
      .orderBy(asc(aircraftBases.displayOrder)),
  ]);
  const byId = new Map<string, string[]>();
  for (const b of bases) {
    const locations = byId.get(b.id) ?? [];
    locations.push(!locations.length && b.mode === "floating" ? "Floating" : b.location ?? "");
    byId.set(b.id, locations);
  }
  return names.map(n => {
    const locations = byId.get(n.aircraftId);
    return { ...n, base: locations?.[0] === "Floating" ? "Floating" : locations?.join(" / ") ?? null };
  });
}
