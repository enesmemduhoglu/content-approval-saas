import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  autoApprovePost,
  claimPostForSlot,
  claimPublication,
  claimSlotRun,
  closeOrphanSlotRuns,
  finishSlotRun,
  loadQueue,
  recordSlotOutcomeForPost,
  withClientPickLock,
} from "./queue-db";
import { createAgency, createInstagramClient, resetDb } from "@tests/helpers/db";
import { createQueuePost } from "@tests/helpers/queue";

beforeEach(async () => {
  await resetDb();
});

async function seed() {
  const agency = await createAgency();
  const client = await createInstagramClient(agency.id);
  return { agency, client };
}

const SLOT = new Date("2026-09-25T16:00:00Z");

describe("claimSlotRun", () => {
  it("aynı slotu yalnızca bir kez sahiplenir — UNIQUE çakışması false döner", async () => {
    const { client } = await seed();
    expect(await claimSlotRun(client.id, SLOT)).toBe(true);
    expect(await claimSlotRun(client.id, SLOT)).toBe(false);
    expect(await claimSlotRun(client.id, SLOT, { outcome: "skipped" })).toBe(false);
    expect(await db.slotRun.count()).toBe(1);
  });

  it("eşzamanlı iki INSERT'ten tam biri kazanır", async () => {
    const { client } = await seed();
    const results = await Promise.all([
      claimSlotRun(client.id, SLOT),
      claimSlotRun(client.id, SLOT),
      claimSlotRun(client.id, SLOT),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("farklı müşterilerin aynı saatteki slotları birbirini engellemez", async () => {
    const { client } = await seed();
    const { client: other } = await seed();
    expect(await claimSlotRun(client.id, SLOT)).toBe(true);
    expect(await claimSlotRun(other.id, SLOT)).toBe(true);
  });
});

describe("finishSlotRun / recordSlotOutcomeForPost", () => {
  it("yazılmış sonucun üzerine yazmaz — önce yazan kalır", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    await claimSlotRun(client.id, SLOT);
    await db.slotRun.updateMany({ where: { clientId: client.id }, data: { postId: post.id } });

    await recordSlotOutcomeForPost(post.id, "published");
    await finishSlotRun(client.id, SLOT, { outcome: "failed", detail: "geç kalan" });

    const run = await db.slotRun.findFirstOrThrow({ where: { clientId: client.id } });
    expect(run.outcome).toBe("published");
  });
});

describe("claimPostForSlot", () => {
  it("aynı postu iki farklı slot sahiplenemez", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    const now = new Date("2026-09-25T16:40:00Z");
    const results = await Promise.all([
      claimPostForSlot({ clientId: client.id, postId: post.id, slotAt: SLOT, now }),
      claimPostForSlot({
        clientId: client.id,
        postId: post.id,
        slotAt: new Date("2026-09-25T16:30:00Z"),
        now,
      }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("başka müşterinin postunu sahiplenemez", async () => {
    const { agency, client } = await seed();
    const { client: other } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    expect(
      await claimPostForSlot({ clientId: other.id, postId: post.id, slotAt: SLOT, now: SLOT })
    ).toBe(false);
  });

  it("eski (bayat) sahiplenme yeniden alınabilir — tekrar denenen video", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    await db.post.update({
      where: { id: post.id },
      data: { slotAt: new Date("2026-09-24T16:00:00Z") },
    });
    expect(
      await claimPostForSlot({ clientId: client.id, postId: post.id, slotAt: SLOT, now: SLOT })
    ).toBe(true);
  });
});

// Hepsi GERÇEK bir transaction içinde (`withClientPickLock`) koşar: tick
// fonksiyonu böyle çağırıyor. Transaction dışında P2002 hiçbir şeyi bozmaz,
// içinde ise sonraki her sorguyu 25P02 ile düşürür — 2026-12-21'de prod'da
// tick'i deviren hata buydu ve transaction'sız bir test onu göremezdi.
describe("claimPublication", () => {
  const NEW_SLOT = new Date("2026-09-26T16:00:00Z");
  const claim = (clientId: string, postId: string) =>
    withClientPickLock(clientId, async (tx) => {
      const id = await claimPublication(tx, {
        postId,
        clientId,
        platform: "tiktok",
        slotAt: NEW_SLOT,
        maxAttempts: 3,
      });
      // Transaction claim'den sonra hâlâ kullanılabilir olmalı (tick burada
      // durmuyor, aynı transaction'da başka sorgular atıyor).
      const after = await tx.postPublication.count();
      return { id, after };
    });

  it("satırı yoksa claimed olarak açar", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    const { id } = await claim(client.id, post.id);
    const row = await db.postPublication.findUniqueOrThrow({ where: { id: id! } });
    expect(row).toMatchObject({ postId: post.id, status: "claimed", attempts: 0, slotAt: NEW_SLOT });
  });

  it("deneme hakkı olan failed satırı aynı transaction'da yeniden açar", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    const old = await db.postPublication.create({
      data: {
        postId: post.id,
        clientId: client.id,
        platform: "tiktok",
        status: "failed",
        attempts: 0,
        slotAt: SLOT,
        error: "TikTok parçanın tamamını almadı: 16777217/16777216 bayt (HTTP 206)",
        uploadUri: "https://upload.example/oturum",
      },
    });
    const { id, after } = await claim(client.id, post.id);
    expect(id).toBe(old.id);
    expect(after).toBe(1);
    const row = await db.postPublication.findUniqueOrThrow({ where: { id: old.id } });
    // attempts sıfırlanmaz, uploadUri korunur (işçi oradan devam etmeyi dener).
    expect(row).toMatchObject({
      status: "claimed",
      attempts: 0,
      error: null,
      slotAt: NEW_SLOT,
      uploadUri: "https://upload.example/oturum",
    });
  });

  it.each([
    ["deneme hakkı bitmiş failed", { status: "failed" as const, attempts: 3 }],
    ["başka slotun aldığı", { status: "claimed" as const, attempts: 0 }],
    ["yayınlanmış", { status: "published" as const, attempts: 1 }],
  ])("%s satırı almaz, transaction'ı da bozmaz", async (_ad, durum) => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    await db.postPublication.create({
      data: { postId: post.id, clientId: client.id, platform: "tiktok", slotAt: SLOT, ...durum },
    });
    const { id, after } = await claim(client.id, post.id);
    expect(id).toBeNull();
    expect(after).toBe(1);
    const row = await db.postPublication.findFirstOrThrow({ where: { postId: post.id } });
    expect(row).toMatchObject({ ...durum, slotAt: SLOT });
  });
});

describe("autoApprovePost", () => {
  it("yalnızca bekleyen postu onaylar ve audit yazar", async () => {
    const { agency, client } = await seed();
    const pending = await createQueuePost(agency.id, client.id, { status: "pending" });
    const rejected = await createQueuePost(agency.id, client.id, { status: "rejected" });

    expect(await autoApprovePost(client.id, pending.id)).toBe(true);
    expect(await autoApprovePost(client.id, pending.id)).toBe(false);
    expect(await autoApprovePost(client.id, rejected.id)).toBe(false);

    expect((await db.post.findUniqueOrThrow({ where: { id: rejected.id } })).status).toBe(
      "rejected"
    );
    const audits = await db.approvalAudit.findMany();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ postId: pending.id, action: "auto_approved", ip: "system" });
  });

  it("başka müşterinin postunu onaylamaz", async () => {
    const { agency, client } = await seed();
    const { client: other } = await seed();
    const post = await createQueuePost(agency.id, client.id, { status: "pending" });
    expect(await autoApprovePost(other.id, post.id)).toBe(false);
  });
});

describe("loadQueue", () => {
  it("yalnızca bu müşterinin kuyruktaki portal postları, sırasıyla", async () => {
    const { agency, client } = await seed();
    const { client: other } = await seed();
    const b = await createQueuePost(agency.id, client.id, { queuePosition: 2 });
    const a = await createQueuePost(agency.id, client.id, { queuePosition: 1 });
    await createQueuePost(agency.id, client.id, { queuePosition: null });
    await createQueuePost(agency.id, other.id);

    expect((await loadQueue(client.id)).map((p) => p.id)).toEqual([a.id, b.id]);
  });
});

describe("closeOrphanSlotRuns", () => {
  const HOUR = 60 * 60_000;
  const NOW = new Date();
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  async function orphan(clientId: string, createdAt: Date, postId: string | null = null) {
    return db.slotRun.create({ data: { clientId, slotAt: createdAt, postId, createdAt } });
  }

  it("sonuçsuz, 3 saatlik, postu idle → failed + açıklama", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id);
    const run = await orphan(client.id, ago(3 * HOUR), post.id);

    expect(await closeOrphanSlotRuns(NOW)).toBe(1);
    const saved = await db.slotRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(saved).toMatchObject({ outcome: "failed", detail: "Slot yarıda kaldı — sonuç yazılamadı" });
  });

  it("postu hâlâ publishing → dokunulmaz (sonucu yayın kancası yazacak)", async () => {
    const { agency, client } = await seed();
    const post = await createQueuePost(agency.id, client.id, { publishStatus: "publishing" });
    const run = await orphan(client.id, ago(3 * HOUR), post.id);

    expect(await closeOrphanSlotRuns(NOW)).toBe(0);
    expect((await db.slotRun.findUniqueOrThrow({ where: { id: run.id } })).outcome).toBeNull();
  });

  it("30 dakikalık sonuçsuz satır → dokunulmaz (tick hâlâ çalışıyor olabilir)", async () => {
    const { client } = await seed();
    const run = await orphan(client.id, ago(30 * 60_000));

    expect(await closeOrphanSlotRuns(NOW)).toBe(0);
    expect((await db.slotRun.findUniqueOrThrow({ where: { id: run.id } })).outcome).toBeNull();
  });

  it("sonucu yazılmış satır → değişmez", async () => {
    const { client } = await seed();
    const run = await db.slotRun.create({
      data: { clientId: client.id, slotAt: ago(5 * HOUR), createdAt: ago(5 * HOUR), outcome: "published" },
    });

    expect(await closeOrphanSlotRuns(NOW)).toBe(0);
    const saved = await db.slotRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(saved).toMatchObject({ outcome: "published", detail: null });
  });
});
