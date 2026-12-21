import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setup, key, makeImage } from "./helpers";
import { processingProposals, aircraftMedia } from "../src/db/schema";
import { createAircraft, createAircraftType } from "../src/domain/directory";
import { waitingPage, retireMedia, keepReupload, reopenMedia, listWaitingGroups, approveMedia, ingestUpload, rejectMedia, setMediaAssociation, updateMediaMetadata } from "../src/domain/media";
import { bringBackForReview } from "../src/domain/intake";

describe("Sending photos again", () => {
  it("keeps both unassigned uploads in Review even when automation uses identical bytes", async () => {
    const t = await setup();
    const batchId = key();
    const ids: string[] = [];
    for (const seed of [101, 102]) {
      const file = { filename: seed + ".jpg", bytes: await makeImage(400, 300, seed), batchId };
      const manual = await ingestUpload(t.db, t.store, t.actor, file);
      ids.push(manual.result.mediaId);
      const [row] = await t.db.select().from(aircraftMedia).where(eq(aircraftMedia.id, manual.result.mediaId));
      await expect(approveMedia(t.db, t.actor, { method: "library", mediaId: row.id,
        contentVersionId: manual.result.contentVersionId, expectedVersion: row.version })).rejects.toThrow("Confirm this photo in Review.");
      const imported = await ingestUpload(t.db, t.store, t.actor, { ...file, batchId: key(), automation: "library" });
      expect(imported.result.mediaId).not.toBe(manual.result.mediaId);
    }
    const groups = await listWaitingGroups(t.db, t.actor.tenantId);
    const first = await waitingPage(t.db, t.actor.tenantId, 1, 1);
    expect((await waitingPage(t.db, t.actor.tenantId, 1, 1, ids[0])).groups[0].photos).toHaveLength(2);
    expect(first.total).toBe(groups.length);
    expect(first.photos).toBe(4);
    expect(first.groups).toEqual(groups.slice(0, 1));
    expect((await waitingPage(t.db, t.actor.tenantId, 999, 1)).groups).toEqual(groups.slice(-1));
    const group = groups.find(g => g.photos.some(p => p.mediaId === ids[0]))!;
    expect(group.photos.map(p => p.mediaId).sort()).toEqual(ids.sort());
    expect(group.associatedAircraftId).toBeNull();
  });

  it("brings a removed photo back to Review and reports an approved one with its aircraft", async () => {
    const t = await setup();
    const ver = async (id: string) => (await t.db.select({ v: aircraftMedia.version }).from(aircraftMedia).where(eq(aircraftMedia.id, id)))[0].v;
    const removed = (await ingestUpload(t.db, t.store, t.actor, { filename: "a.png", bytes: await makeImage(400, 300, 1201) })).result;
    await rejectMedia(t.db, t.actor, key(), { mediaId: removed.mediaId, expectedVersion: await ver(removed.mediaId), reason: "Removed in Review" });

    const type = (await createAircraftType(t.db, t.actor, key(), { manufacturer: "Gulfstream", model: "G550", category: "ultra_long_range_jet" })).result.aircraftTypeId;
    const ac = (await createAircraft(t.db, t.actor, key(), { aircraftTypeId: type, registration: "N818CJ" })).result.aircraftId;
    const done = (await ingestUpload(t.db, t.store, t.actor, { filename: "b.png", bytes: await makeImage(400, 300, 1202) })).result;
    await updateMediaMetadata(t.db, t.actor, key(), { mediaId: done.mediaId, expectedVersion: await ver(done.mediaId), classification: "exterior" });
    await setMediaAssociation(t.db, t.actor, key(), { mediaId: done.mediaId, expectedVersion: await ver(done.mediaId), status: "actual_aircraft", aircraftId: ac });
    await approveMedia(t.db, t.actor, { mediaId: done.mediaId, contentVersionId: done.contentVersionId, expectedVersion: await ver(done.mediaId) });
    const waiting = (await ingestUpload(t.db, t.store, t.actor, { filename: "c.png", bytes: await makeImage(400, 300, 1203) })).result;

    // The same three files sent again: reused, not copied.
    const again = await Promise.all([1201, 1202, 1203].map(async (s, i) => (await ingestUpload(t.db, t.store, t.actor, { filename: `${i}.png`, bytes: await makeImage(400, 300, s) }))));
    expect(again.every((r) => r.replayed)).toBe(true);
    const st = await bringBackForReview(t.db, t.actor, again.map((r) => r.result.mediaId));
    expect(st.reopened).toEqual([removed.mediaId]);
    expect(st.waiting).toEqual([waiting.mediaId]);
    expect(st.approved).toEqual([{ mediaId: done.mediaId, aircraftId: ac }]);
    const [m] = await t.db.select().from(aircraftMedia).where(eq(aircraftMedia.id, removed.mediaId));
    expect(m.reviewState).toBe("needs_review");
    const [request] = await t.db.select().from(processingProposals).where(eq(processingProposals.proposalType, "reupload"));
    expect(request.aircraftMediaId).toBe(done.mediaId);
    await keepReupload(t.db, t.actor, done.mediaId, request.id);
    const [kept] = await t.db.select().from(processingProposals).where(eq(processingProposals.id, request.id));
    expect(kept.state).toBe("rejected");
    await retireMedia(t.db, t.actor, key(), { mediaId: waiting.mediaId });
    const restored = await bringBackForReview(t.db, t.actor, [waiting.mediaId]);
    expect(restored.reopened).toEqual([waiting.mediaId]);
    await reopenMedia(t.db, t.actor, key(), { mediaId: done.mediaId, expectedVersion: await ver(done.mediaId) });
    expect((await listWaitingGroups(t.db, t.actor.tenantId)).flatMap(g => g.photos.map(p => p.mediaId))).toContain(done.mediaId);
  });
});
