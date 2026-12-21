import { it, expect, vi } from "vitest";
import { setup, makeImage } from "./helpers";
import { fleetSnapshot } from "../src/domain/fleetCache";
import { getPreview } from "../src/domain/preview";
import { organisations } from "../src/db/schema";
import { LIBRARY_TENANT_ID } from "../src/domain/library";
import sharp from "sharp";

it("isolates tenants, reuses reads and refreshes after writes", async () => {
  const { db, actor } = await setup();
  const read = () => fleetSnapshot(db, actor.tenantId, false);
  const first = await read();
  expect(await read()).toBe(first);
  expect(await first.loadDetails(first.rows)).toBe(await first.loadDetails(first.rows));
  expect(await fleetSnapshot(db, LIBRARY_TENANT_ID, true)).not.toBe(first);
  await db.insert(organisations).values({ tenantId: actor.tenantId, canonicalName: "Test Air", normalizedName: "testair" });
  expect(await read()).not.toBe(first);
});

it("coalesces previews, retries failures and preserves original files", async () => {
  const bytes = await makeImage(1200, 800, 42);
  const load = vi.fn(async () => ({ bytes, mimeType: "image/png" }));
  await expect(getPreview("a", async () => { throw Error("offline"); })).rejects.toThrow("offline");
  const [a,b] = await Promise.all([getPreview("a", load), getPreview("a", load)]);
  expect(a).toBe(b);
  expect(await getPreview("a", load)).toBe(a);
  expect(load).toHaveBeenCalledTimes(1);
  expect((await sharp(a.bytes).metadata()).width).toBe(480);
  expect((await sharp(bytes).metadata()).width).toBe(1200);
});
