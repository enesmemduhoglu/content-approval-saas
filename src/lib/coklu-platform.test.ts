import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/storage-r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage-r2")>();
  return {
    ...actual,
    r2Configured: vi.fn(() => true),
    deleteObject: vi.fn(async () => true),
  };
});
vi.mock("@/lib/alerts", () => ({ sendAlert: vi.fn(async () => undefined) }));

import type { Platform, PublicationStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { deleteObject } from "@/lib/storage-r2";
import { DELETABLE_OUTSIDE, getClientScopedDb } from "@/lib/client-scoped-db";
import { runMediaRetention } from "@/lib/media-retention";
import {
  attachPostToSlotRun,
  claimSlotRun,
  closeOrphanSlotRuns,
  finishSlotRun,
  loadPickCandidates,
  recentSlotRunTimes,
  recordSlotOutcomeForPost,
  withClientPickLock,
} from "@/lib/queue-db";
import { createAgency, createClient, resetDb } from "@tests/helpers/db";
import { createPortalPost } from "@tests/helpers/portal";

/**
 * V13a (K37) — çok platform temeli. Kanal bağlı değilken her şey bugünkü gibi
 * davranmalı; bu dosya yeni tabloların Instagram yoluna sızmadığını ve
 * YouTube/TikTok kayıtlarının doğru yerde göründüğünü sınar.
 */

const NOW = new Date("2026-12-10T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let agencyId: string;
let clientId: string;

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  const agency = await createAgency();
  agencyId = agency.id;
  clientId = (await createClient(agency.id)).id;
});

function addPublication(
  postId: string,
  platform: Platform,
  status: PublicationStatus,
  at: Date,
  over: { attempts?: number } = {}
) {
  return db.postPublication.create({
    data: {
      postId,
      clientId,
      platform,
      status,
      slotAt: at,
      publishedAt: status === "published" ? at : null,
      attempts: over.attempts ?? 1,
      updatedAt: at,
    },
  });
}

async function connect(platform: "youtube" | "tiktok") {
  await db.clientChannel.create({ data: { clientId, platform, refreshToken: "enc:v1:x" } });
  await db.platformSchedule.create({ data: { clientId, platform, slots: ["10:00"], enabled: true } });
}

describe("SlotRun — platformlar birbirinin kaydına dokunmaz", () => {
  const slotAt = new Date("2026-12-10T09:00:00Z");

  it("aynı anda Instagram ve YouTube slotu iki ayrı satır; eski çağrı Instagram'a yazar", async () => {
    expect(await claimSlotRun(clientId, slotAt)).toBe(true);
    expect(await claimSlotRun(clientId, slotAt, { platform: "youtube" })).toBe(true);
    expect(await claimSlotRun(clientId, slotAt)).toBe(false);
    expect(await recentSlotRunTimes(clientId, ago(DAY))).toEqual([slotAt]);
    expect(await recentSlotRunTimes(clientId, ago(DAY), "video", "youtube")).toEqual([slotAt]);
    expect(await recentSlotRunTimes(clientId, ago(DAY), "video", "tiktok")).toEqual([]);
  });

  it("Instagram'ın sonucu ve post bağı YouTube satırını değiştirmez", async () => {
    const post = await createPortalPost(agencyId, clientId);
    await claimSlotRun(clientId, slotAt);
    await claimSlotRun(clientId, slotAt, { platform: "youtube" });
    await attachPostToSlotRun(clientId, slotAt, post.id);
    await db.slotRun.updateMany({ where: { platform: "youtube" }, data: { postId: post.id } });

    await recordSlotOutcomeForPost(post.id, "published");
    await finishSlotRun(clientId, slotAt, { outcome: "published" });

    const yt = await db.slotRun.findFirstOrThrow({ where: { platform: "youtube" } });
    expect(yt.outcome).toBeNull();
    const ig = await db.slotRun.findFirstOrThrow({ where: { platform: "instagram" } });
    expect(ig.outcome).toBe("published");
  });

  it("yetim kapatma yalnızca Instagram satırlarına bakar", async () => {
    const old = ago(5 * 60 * 60 * 1000);
    await db.slotRun.create({ data: { clientId, slotAt: old, createdAt: old } });
    await db.slotRun.create({ data: { clientId, slotAt: old, createdAt: old, platform: "youtube" } });

    expect(await closeOrphanSlotRuns(NOW)).toBe(1);
    const yt = await db.slotRun.findFirstOrThrow({ where: { platform: "youtube" } });
    expect(yt.outcome).toBeNull();
  });
});

describe("loadPickCandidates", () => {
  it("kuyruk + arşiv, yayın kayıtlarıyla; dosyası silinmiş yayınlanmış video yok; reklam yok", async () => {
    const queued = await createPortalPost(agencyId, clientId);
    const archived = await createPortalPost(agencyId, clientId, { queuePosition: null });
    await db.post.update({ where: { id: archived.id }, data: { isArchive: true, archivePosition: 1 } });
    const gone = await createPortalPost(agencyId, clientId, { publishStatus: "published", videoKey: null });
    const outside = await createPortalPost(agencyId, clientId, { queuePosition: null });
    const ad = await createPortalPost(agencyId, clientId, { queuePosition: null });
    await db.post.update({ where: { id: ad.id }, data: { isAd: true } });
    await addPublication(queued.id, "youtube", "published", ago(DAY));

    const rows = await loadPickCandidates(clientId);
    const ids = rows.map((r) => r.id).sort();
    expect(ids).toEqual([queued.id, archived.id].sort());
    expect(ids).not.toContain(gone.id);
    expect(ids).not.toContain(outside.id);
    const q = rows.find((r) => r.id === queued.id)!;
    expect(q.hasFile).toBe(true);
    expect(q.publications).toEqual([
      expect.objectContaining({ platform: "youtube", status: "published", attempts: 1 }),
    ]);
  });

  it("seçim kilidi aynı müşteride sırayla çalışır", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = withClientPickLock(clientId, async () => {
      order.push("1-başladı");
      await gate;
      order.push("1-bitti");
    });
    // İlk transaction kilidi aldıktan sonra ikinci denesin.
    await new Promise((r) => setTimeout(r, 150));
    const second = withClientPickLock(clientId, async () => {
      order.push("2-başladı");
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(order).toEqual(["1-başladı"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["1-başladı", "1-bitti", "2-başladı"]);
  });
});

describe("portal kapsamı", () => {
  const scoped = () => getClientScopedDb({ clientId, clientUserId: "u1" });

  it("YouTube'a giden taze video kuyrukta görünmez; arşiv kuyruk dışında görünmez", async () => {
    const waiting = await createPortalPost(agencyId, clientId);
    const toYoutube = await createPortalPost(agencyId, clientId);
    const failedYt = await createPortalPost(agencyId, clientId);
    await addPublication(toYoutube.id, "youtube", "published", ago(DAY));
    await addPublication(failedYt.id, "youtube", "failed", ago(DAY));
    const archived = await createPortalPost(agencyId, clientId, { queuePosition: null });
    await db.post.update({ where: { id: archived.id }, data: { isArchive: true } });

    const queue = (await scoped().posts.listQueue()).map((p) => p.id);
    expect(queue).toEqual([waiting.id, failedYt.id]);
    expect((await scoped().posts.listOutside()).map((p) => p.id)).not.toContain(archived.id);
  });

  it("kuyruk dışı silme tanımı arşivi ve YouTube'a gitmiş videoyu kapsamaz", async () => {
    const archived = await createPortalPost(agencyId, clientId, { queuePosition: null, status: "rejected" });
    await db.post.update({ where: { id: archived.id }, data: { isArchive: true } });
    const sent = await createPortalPost(agencyId, clientId, { queuePosition: null, status: "rejected" });
    await addPublication(sent.id, "youtube", "published", ago(DAY));
    const plain = await createPortalPost(agencyId, clientId, { queuePosition: null, status: "rejected" });

    const rows = await db.post.findMany({ where: { clientId, ...DELETABLE_OUTSIDE }, select: { id: true } });
    expect(rows.map((r) => r.id)).toEqual([plain.id]);
  });
});

describe("saklama — çok platform", () => {
  async function publishedOnIg(at: Date) {
    const post = await createPortalPost(agencyId, clientId, { status: "approved", publishStatus: "published" });
    return db.post.update({ where: { id: post.id }, data: { publishedAt: at } });
  }

  it("kanalsız müşteride bugünkü kural: Instagram'dan 2 gün sonra silinir", async () => {
    const post = await publishedOnIg(ago(2 * DAY + 60_000));
    expect((await runMediaRetention(NOW)).archived).toBe(1);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).videoKey).toBeNull();
  });

  it("YouTube bağlıyken Instagram'da çıkıp YouTube'u bekleyen video 30 güne kadar durur (güvenlik süresi)", async () => {
    await connect("youtube");
    // 2026-12-07 kararı: her video her yere gider; 7 günde YouTube'a gitmeden silinmemeli.
    const fresh = await publishedOnIg(ago(8 * DAY));
    const old = await publishedOnIg(ago(30 * DAY + 60_000));

    expect((await runMediaRetention(NOW)).archived).toBe(1);
    expect((await db.post.findUniqueOrThrow({ where: { id: fresh.id } })).videoKey).not.toBeNull();
    expect((await db.post.findUniqueOrThrow({ where: { id: old.id } })).videoKey).toBeNull();
  });

  it("YouTube'da çıkmış, Instagram'a hiç gitmemiş video 30. günde silinir", async () => {
    await connect("youtube");
    const post = await createPortalPost(agencyId, clientId);
    await addPublication(post.id, "youtube", "published", ago(30 * DAY + 60_000));

    expect((await runMediaRetention(NOW)).archived).toBe(1);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).videoKey).toBeNull();
    expect(vi.mocked(deleteObject)).toHaveBeenCalledWith(post.videoKey);
  });

  it("arşiv videosu 7 günde silinmez, iki platform tamamlanınca silinir", async () => {
    await connect("youtube");
    await connect("tiktok");
    const post = await createPortalPost(agencyId, clientId, { queuePosition: null });
    await db.post.update({ where: { id: post.id }, data: { isArchive: true } });
    await addPublication(post.id, "youtube", "published", ago(20 * DAY));

    expect((await runMediaRetention(NOW)).archived).toBe(0);
    await addPublication(post.id, "tiktok", "published", ago(3 * DAY));
    expect((await runMediaRetention(NOW)).archived).toBe(1);
  });

  it("yükleme sürerken dosya silinmez", async () => {
    await connect("youtube");
    await connect("tiktok");
    const post = await publishedOnIg(ago(8 * DAY));
    await addPublication(post.id, "youtube", "published", ago(8 * DAY));
    await addPublication(post.id, "tiktok", "uploading", ago(60_000));

    expect((await runMediaRetention(NOW)).archived).toBe(0);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).videoKey).not.toBeNull();
  });
});
