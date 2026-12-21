import { processingProposals, mediaAssociations, sourceEvidence } from "@/db/schema";
import { keepAssignment, reopenAction } from "../../actions";
import Link from "next/link";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { aircraftMedia, aircraftTypes, organisations } from "@/db/schema";
import { requireOwner } from "@/lib/session";
import { AIRCRAFT_CATEGORIES, AIRCRAFT_CATEGORY_LABEL, CLASSIFICATION_LABEL } from "@/domain/constants";
import { waitingPage } from "@/domain/media";
import { getAircraftNames } from "@/domain/catalogue";
import { assignDefaults } from "@/domain/reviewDefaults";
import { Flash, one, type SP } from "../../_components/ui";
import ReviewSheet, { type SheetGroup } from "../../_components/ReviewSheet";
import { serverT } from "@/lib/uiLang";

/** Sets shown at once; the rest follow as these are saved. */
const PAGE = 12;
const num = (v: number | null | undefined) => (v == null ? "" : String(v));

export default async function ReviewQueue({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const t = await serverT();
  const { actor, readOnly } = await requireOwner();
  const db = await getDb();
  const { groups, total, page, photos: waitingPhotos } = await waitingPage(db, actor.tenantId, Number(one(sp.page)), PAGE);
  const requests = await db.select({ request: { id: processingProposals.id, proposal: processingProposals.proposal },
    photo: { id: aircraftMedia.id, version: aircraftMedia.version, currentContentVersionId: aircraftMedia.currentContentVersionId, primaryClassification: aircraftMedia.primaryClassification },
    assignment: { aircraftId: mediaAssociations.aircraftId, aircraftTypeId: mediaAssociations.aircraftTypeId }, filename: sourceEvidence.originalFilename })
    .from(processingProposals)
    .innerJoin(aircraftMedia, eq(aircraftMedia.id, processingProposals.aircraftMediaId))
    .leftJoin(sourceEvidence, eq(sourceEvidence.id, aircraftMedia.createdSourceEvidenceId))
    .leftJoin(mediaAssociations, and(eq(mediaAssociations.aircraftMediaId, aircraftMedia.id), eq(mediaAssociations.active, true)))
    .where(and(eq(processingProposals.tenantId, actor.tenantId), eq(aircraftMedia.tenantId, actor.tenantId),
      eq(processingProposals.proposalType, "reupload"), eq(processingProposals.state, "pending"),
      eq(aircraftMedia.lifecycleState, "active"), eq(aircraftMedia.reviewState, "approved")))
    .orderBy(desc(processingProposals.createdAt));
  const duplicates = [...new Map(requests.filter(r => r.request.proposal.version === r.photo.version)
    .reverse().map(r => [r.photo.id, r])).values()].reverse();
  const catalogue = await getAircraftNames(db, actor.tenantId, groups.length ? undefined : duplicates.flatMap(r => r.assignment?.aircraftId ? [r.assignment.aircraftId] : []));
  const orgs = !groups.length ? [] : await db.select({ id: organisations.id, canonicalName: organisations.canonicalName }).from(organisations).where(and(eq(organisations.tenantId, actor.tenantId), eq(organisations.active, true))).orderBy(asc(organisations.canonicalName));
  const types = !groups.length && !duplicates.length ? [] : await db.select({ id: aircraftTypes.id, manufacturer: aircraftTypes.manufacturer, model: aircraftTypes.model, category: aircraftTypes.category }).from(aircraftTypes).where(and(eq(aircraftTypes.tenantId, actor.tenantId), eq(aircraftTypes.active, true))).orderBy(asc(aircraftTypes.model));
  const typeLabel = new Map(types.map((ty) => [ty.id, `${ty.manufacturer} ${ty.model}`]));
  const typeGroups = [...AIRCRAFT_CATEGORIES, "none" as const]
    .map((k) => ({
      key: k,
      label: k === "none" ? t("No category") : t(AIRCRAFT_CATEGORY_LABEL[k]),
      items: types
        .filter((ty) => (k === "none" ? !ty.category || !(AIRCRAFT_CATEGORIES as readonly string[]).includes(ty.category) : ty.category === k))
        .map((ty) => ({ id: ty.id, label: `${ty.manufacturer} ${ty.model}` })),
    }))
    .filter((g) => g.items.length > 0);

  const sheet: SheetGroup[] = [];
  for (const g of groups) {
    const d = await assignDefaults(db, actor.tenantId, { cardText: g.evidenceText, catalogue, associatedAircraftId: g.associatedAircraftId });
    const p = d.parsed;
    sheet.push({
      key: g.key,
      receivedAt: g.photos[0].receivedAt.toISOString().slice(0, 16).replace("T", " "),
      label: g.label ?? (!g.associatedAircraftId && !g.evidenceText ? t("Choose an aircraft or type") : null),
      photos: g.photos.map((x) => ({ mediaId: x.mediaId, src: x.contentVersionId ? `/api/media/${x.contentVersionId}` : null, filename: x.filename, classification: x.classification, autoReason: x.autoReason })),
      cardText: g.evidenceText,
      notes: d.notes,
      defaults: {
        operator: d.operator, newOperatorName: d.newOperatorName, aircraft: d.aircraft, type: d.type,
        tail: p?.tail ?? "", yom: num(p?.yom), yor: num(p?.yor), capacity: num(p?.capacity), wifi: p?.wifi ?? "unknown", wifiDetail: p?.wifiDetail ?? "", smoking: p?.smoking ?? "unknown", pets: p?.pets ?? "unknown", notes: p?.notes ?? "",
        baseMode: p?.base?.mode ?? "", baseLocations: p?.base?.locations.join(", ") ?? "",
      },
    });
  }

  const others = await db
    .select({ id: aircraftMedia.id, reviewState: aircraftMedia.reviewState, currentContentVersionId: aircraftMedia.currentContentVersionId, primaryClassification: aircraftMedia.primaryClassification })
    .from(aircraftMedia)
    .where(and(eq(aircraftMedia.tenantId, actor.tenantId), inArray(aircraftMedia.reviewState, ["rejected", "failed", "partially_processed", "processing"])))
    .orderBy(desc(aircraftMedia.createdAt));


  return (
    <>
      <h1>{t("Review")}</h1>
      <Flash error={one(sp.error)} ok={one(sp.ok)} />
      <p><Link href="/photos">{t("Find an approved photo to review again")}</Link></p>
      {duplicates.length > 0 && <section className="card">
        <h2>{t("Previously approved photos uploaded again")} ({duplicates.length})</h2>
        <p>{t("Keep the current assignment or reopen the photo. Reopening removes it from approved photos until you approve it again.")}</p>
        {duplicates.map(({photo, request, assignment, filename}) => {
          const ac = catalogue.find(c => c.aircraftId === assignment?.aircraftId);
          const target = ac ? [ac.operator, ac.aircraft, ac.tail].filter(Boolean).join(" · ") : typeLabel.get(assignment?.aircraftTypeId ?? "") ?? t("Check assignment");
          return <article key={photo.id} className="card">
            <Link href={`/review/${photo.id}`}>
              {photo.currentContentVersionId && <img width="150" src={`/api/media/${photo.currentContentVersionId}`} alt={filename ?? ""} />}
              <p>{filename} · {t(CLASSIFICATION_LABEL[photo.primaryClassification])} · {target}</p>
              {t("Review history or reassign")}
            </Link>
            {typeof request.proposal.cardText === "string" && <pre className="cardtext">{request.proposal.cardText}</pre>}
            <form action={keepAssignment}>
              <input type="hidden" name="mediaId" value={photo.id} />
              <input type="hidden" name="requestId" value={request.id} />
              <input type="hidden" name="expectedVersion" value={photo.version} />
              <button disabled={readOnly}>{t("Keep assignment")}</button>{" "}
              <button disabled={readOnly} formAction={reopenAction} className="secondary">{t("Reopen for review")}</button>
            </form>
          </article>;
        })}
      </section>}
      {total === 0 ? duplicates.length ? null : (
        <div className="card muted">{t("Nothing waiting for review.")} <Link href="/intake">{t("Upload photos")}</Link></div>
      ) : (
        <>
          <p className="muted small">
            {total === 1
              ? t("{text}, in {n} set sent together.", { n: 1, text: waitingPhotos === 1 ? t("{n} photo waiting", { n: 1 }) : t("{n} photos waiting", { n: waitingPhotos }) })
              : t("{text}, in {n} sets sent together.", { n: total, text: waitingPhotos === 1 ? t("{n} photo waiting", { n: 1 }) : t("{n} photos waiting", { n: waitingPhotos }) })}
            {" "}{t("Fill in each set and press its Save button; you stay on this page.")}
            {page > 1 && <Link href={`/review?page=${page - 1}`}> ← {t("Newer")}</Link>}
            {total > PAGE && <span> {page} / {Math.ceil(total / PAGE)} </span>}
            {page * PAGE < total && <Link href={`/review?page=${page + 1}`}>{t("Older")} →</Link>}
          </p>
          <ReviewSheet
            groups={sheet}
            readOnly={readOnly}
            operators={orgs.map((o) => ({ id: o.id, name: o.canonicalName }))}
            aircraft={catalogue.map((r) => ({ id: r.aircraftId, label: `${r.tail ?? t("no tail yet")} —${r.aircraft}${r.operator ? ` — ${r.operator}` : ""}`, aircraftTypeId: r.aircraftTypeId, typeLabel: typeLabel.get(r.aircraftTypeId) ?? r.aircraft, operatorId: r.operatorId }))}
            typeGroups={typeGroups}
          />
        </>
      )}
      {others.length > 0 && (
        <details className="card collapse">
          <summary>{t("Rejected or not processed ({n})", { n: others.length })}</summary>
          <div className="thumbs" style={{ marginTop: 8 }}>
            {others.map((m) => (
              <Link key={m.id} href={`/review/${m.id}`} title={`${m.reviewState.replace(/_/g, " ")} · ${t(CLASSIFICATION_LABEL[m.primaryClassification])}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/media/${m.currentContentVersionId}`} alt={m.reviewState.replace(/_/g, " ")} />
              </Link>
            ))}
          </div>
          <p className="muted small">{t("Open a photo to reopen it for review.")}</p>
        </details>
      )}
    </>
  );
}
