import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * V13a (K37) — Instagram slotu yeni seçiciden (`pickForPlatform`) geçiyor.
 * Yayının kendisi burada önemli değil (Instagram çağrısı hata verir); bakılan,
 * slotun HANGİ videoyu sahiplendiği.
 */
vi.mock("@/lib/instagram", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/instagram")>();
  return {
    ...actual,
    publishToInstagram: vi.fn(),
    checkMediaLiveness: vi.fn(),
    createReelContainer: vi.fn(),
    finalizeContainer: vi.fn(),
  };
});
vi.mock("@/lib/storage-r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage-r2")>();
  return { ...actual, signGetUrl: vi.fn() };
});
vi.mock("@/lib/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email")>();
  return { ...actual, sendRawEmail: vi.fn(), sendAgencyNoticeEmail: vi.fn() };
});
vi.mock("@/lib/push", () => ({
  notifyClientUsers: vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 })),
}));
vi.mock("@/lib/media-retention", () => ({
  retentionDue: vi.fn(() => false),
  runMediaRetention: vi.fn(async () => ({ archived: 0, purged: 0, failed: 0 })),
}));
vi.mock("@upstash/qstash", async () => (await import("@tests/helpers/qstash")).qstashModule());
vi.mock("@/lib/alerts", () => ({ sendAlert: vi.fn(async () => undefined) }));

import { POST } from "./route";
import { db } from "@/lib/db";
import { sendAgencyNoticeEmail, sendRawEmail } from "@/lib/email";
import { IGError, createReelContainer } from "@/lib/instagram";
import { signGetUrl } from "@/lib/storage-r2";
import { createAgency, createInstagramClient, resetDb } from "@tests/helpers/db";
import { createPublishSettings, createQueuePost, slotMinutesAgo } from "@tests/helpers/queue";
import { qstashMock, resetQstashMock } from "@tests/helpers/qstash";
import { syncQueueWakes } from "@/lib/queue-wake";

const CRON_SECRET = "q".repeat(40);
const DAY = 24 * 60 * 60 * 1000;

const slotWake = () =>
  new Request("http://localhost/api/queue/tick", {
    method: "POST",
    headers: { authorization: `Bearer ${CRON_SECRET}` },
    body: JSON.stringify({ kind: "slot" }),
  });

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.stubEnv("APP_URL", "https://app.example");
  vi.stubEnv("QSTASH_TOKEN", "test-token");
  resetQstashMock();
  vi.mocked(sendRawEmail).mockResolvedValue({ sent: true });
  vi.mocked(sendAgencyNoticeEmail).mockResolvedValue({ sent: true });
  vi.mocked(signGetUrl).mockResolvedValue("https://r2.example/v.mp4?X-Amz-Signature=s");
  vi.mocked(createReelContainer).mockRejectedValue(new IGError("Instagram API'ye ulaşılamadı"));
});

async function seed() {
  const agency = await createAgency();
  const client = await createInstagramClient(agency.id);
  const { slot } = slotMinutesAgo(5);
  await createPublishSettings(client.id, { slots: [slot] });
  return { agency, client };
}

async function slotPost(clientId: string) {
  const run = await db.slotRun.findFirstOrThrow({ where: { clientId, platform: "instagram" } });
  return run.postId;
}

describe("tick — Instagram slotu çok platformlu dünyada", () => {
  it("bugün YouTube'a ayrılmış videoyu atlar, sıradakini alır", async () => {
    const { agency, client } = await seed();
    const first = await createQueuePost(agency.id, client.id);
    const second = await createQueuePost(agency.id, client.id);
    await db.postPublication.create({
      data: { postId: first.id, clientId: client.id, platform: "youtube", status: "claimed", slotAt: new Date() },
    });

    await POST(slotWake());

    expect(await slotPost(client.id)).toBe(second.id);
  });

  it("taze video kalmadıysa YouTube'da çıkmış, Instagram'a gitmemiş videoyu tekrar olarak alır", async () => {
    const { agency, client } = await seed();
    const shown = await createQueuePost(agency.id, client.id);
    const yesterday = new Date(Date.now() - DAY);
    await db.postPublication.create({
      data: {
        postId: shown.id,
        clientId: client.id,
        platform: "youtube",
        status: "published",
        slotAt: yesterday,
        publishedAt: yesterday,
      },
    });

    await POST(slotWake());

    expect(await slotPost(client.id)).toBe(shown.id);
  });

  it("kanal ve yayın kaydı yokken bugünkü gibi kuyruğun başını alır", async () => {
    const { agency, client } = await seed();
    const first = await createQueuePost(agency.id, client.id);
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await slotPost(client.id)).toBe(first.id);
  });
});

describe("tick — YouTube slotu (V13b)", () => {
  async function seedYoutube(
    opts: { igSlot?: string; ytSlot?: string; igDays?: number[]; ytDays?: number[] } = {}
  ) {
    vi.stubEnv("YOUTUBE_CLIENT_ID", "cid");
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "csecret");
    const agency = await createAgency();
    const client = await createInstagramClient(agency.id);
    const { slot } = slotMinutesAgo(5);
    // Instagram'ın saati varsayılan olarak geçmişte değil: yalnız YouTube vadeli.
    await createPublishSettings(client.id, {
      slots: [opts.igSlot ?? "03:17"],
      ...(opts.igDays ? { days: opts.igDays } : {}),
    });
    await db.clientChannel.create({
      data: {
        clientId: client.id,
        platform: "youtube",
        refreshToken: "enc:v1:x",
        connectedAt: new Date("2026-01-01T00:00:00Z"),
      },
    });
    await db.platformSchedule.create({
      data: {
        clientId: client.id,
        platform: "youtube",
        slots: [opts.ytSlot ?? slot],
        enabled: true,
        ...(opts.ytDays ? { days: opts.ytDays } : {}),
      },
    });
    return { agency, client, slot };
  }

  it("videoyu seçer, yayın kaydını claimed yazar ve işçiyi tetikler", async () => {
    const { agency, client } = await seedYoutube();
    // Instagram yayın yapamıyor → YouTube yeni videoyu da alabilir.
    await db.client.update({ where: { id: client.id }, data: { instagramTokenExpiry: new Date(Date.now() - 1000) } });
    const post = await createQueuePost(agency.id, client.id);

    const body = await (await POST(slotWake())).json();

    expect(body.platformQueued).toBe(1);
    const pub = await db.postPublication.findFirstOrThrow({ where: { clientId: client.id } });
    expect(pub).toMatchObject({ postId: post.id, platform: "youtube", status: "claimed" });
    const run = await db.slotRun.findFirstOrThrow({ where: { clientId: client.id, platform: "youtube" } });
    expect(run).toMatchObject({ postId: post.id, outcome: null });
    expect(qstashMock.published.map((m) => m.url)).toContain(`https://app.example/api/platform/upload/${pub.id}`);
  });

  // Slotun İstanbul'daki ISO hafta günü (1 = Pazartesi): günlere bağlı vakalar.
  function slotWeekday(): number {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Istanbul", weekday: "short" }).format(
      slotMinutesAgo(5).slotAt
    );
    return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(name) + 1;
  }

  it("YouTube kendi günlerine bakar: bugün seçili değilse slot yok, video harcanmaz", async () => {
    const today = slotWeekday();
    const { agency, client } = await seedYoutube({ ytDays: [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== today) });
    await db.client.update({ where: { id: client.id }, data: { instagramTokenExpiry: new Date(Date.now() - 1000) } });
    await createQueuePost(agency.id, client.id);

    const body = await (await POST(slotWake())).json();

    expect(body.platformQueued ?? 0).toBe(0);
    expect(await db.postPublication.count()).toBe(0);
    expect(await db.slotRun.count({ where: { clientId: client.id, platform: "youtube" } })).toBe(0);
  });

  it("Instagram'ın günü olmayan günde de YouTube çalışır", async () => {
    const today = slotWeekday();
    const { agency, client } = await seedYoutube({
      igDays: [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== today),
      ytDays: [today],
    });
    await db.client.update({ where: { id: client.id }, data: { instagramTokenExpiry: new Date(Date.now() - 1000) } });
    const post = await createQueuePost(agency.id, client.id);

    const body = await (await POST(slotWake())).json();

    expect(body.platformQueued).toBe(1);
    expect(await db.postPublication.findFirstOrThrow({ where: { clientId: client.id } })).toMatchObject({
      postId: post.id,
      platform: "youtube",
    });
  });

  it("gün listesi boşsa (kapalı) hiç slot üretilmez — `queue.ts`'in 'boş = her gün' kuralına düşmez", async () => {
    const { agency, client } = await seedYoutube({ ytDays: [] });
    await db.client.update({ where: { id: client.id }, data: { instagramTokenExpiry: new Date(Date.now() - 1000) } });
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await db.postPublication.count()).toBe(0);
    expect(await db.slotRun.count({ where: { clientId: client.id, platform: "youtube" } })).toBe(0);
  });

  it("Instagram'da dün çıkan video bugün YouTube'a aktarılır; yeni videoya dokunulmaz", async () => {
    const { agency, client } = await seedYoutube();
    await createQueuePost(agency.id, client.id);
    const yesterday = await createQueuePost(agency.id, client.id, { publishStatus: "published" });
    await db.post.update({
      where: { id: yesterday.id },
      data: { publishedAt: new Date(Date.now() - DAY), slotAt: new Date(Date.now() - DAY) },
    });

    const body = await (await POST(slotWake())).json();

    expect(body.platformQueued).toBe(1);
    const pub = await db.postPublication.findFirstOrThrow({ where: { clientId: client.id } });
    expect(pub.postId).toBe(yesterday.id);
  });

  it("Instagram yayın yapabiliyorken yeni video YouTube'a gitmez: slot boş geçer", async () => {
    const { agency, client } = await seedYoutube({ igSlot: "23:59" });
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await db.postPublication.count()).toBe(0);
    const run = await db.slotRun.findFirstOrThrow({ where: { clientId: client.id, platform: "youtube" } });
    expect(run).toMatchObject({ outcome: "empty", detail: "Uygun video yok" });
  });

  it("aktarılacak video yoksa arşiv videosu gider; yeni videoya dokunulmaz", async () => {
    const { agency, client } = await seedYoutube({ igSlot: "23:59" });
    await createQueuePost(agency.id, client.id);
    const archived = await createQueuePost(agency.id, client.id, { queuePosition: null });
    await db.post.update({ where: { id: archived.id }, data: { isArchive: true, archivePosition: 1 } });

    await POST(slotWake());

    expect((await db.postPublication.findFirstOrThrow({ where: { clientId: client.id } })).postId).toBe(archived.id);
  });

  it("günlük kota doluysa slot boş, video harcanmaz", async () => {
    vi.stubEnv("YOUTUBE_DAILY_UPLOAD_LIMIT", "1");
    const { agency, client } = await seedYoutube();
    const other = await createQueuePost(agency.id, client.id);
    await db.postPublication.create({
      data: { postId: other.id, clientId: client.id, platform: "youtube", status: "published", slotAt: new Date() },
    });
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await db.postPublication.count()).toBe(1);
    const run = await db.slotRun.findFirstOrThrow({ where: { clientId: client.id, platform: "youtube" } });
    expect(run.detail).toContain("günlük sınırı");
  });

  it("kanal kopuksa YouTube slotu hiç üretilmez", async () => {
    const { agency, client } = await seedYoutube();
    await db.clientChannel.updateMany({ data: { status: "revoked" } });
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await db.slotRun.count({ where: { platform: "youtube" } })).toBe(0);
  });

  it("duraklatılmışsa YouTube slotuna da paused yazılır", async () => {
    const { agency, client } = await seedYoutube();
    await db.publishSettings.update({ where: { clientId: client.id }, data: { paused: true } });
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await db.slotRun.findFirstOrThrow({ where: { platform: "youtube" } })).toMatchObject({ outcome: "paused" });
    expect(await db.postPublication.count()).toBe(0);
  });

  it("uyandırma senkronu YouTube saatini de kurar; YouTube env'i yoksa kurmaz", async () => {
    const { client } = await seedYoutube({ ytSlot: "06:45" });
    await db.publishSettings.update({ where: { clientId: client.id }, data: { slots: ["12:00"] } });
    await syncQueueWakes();
    const minutes = () =>
      new Set(
        qstashMock.published
          .filter((m) => m.notBefore)
          .map((m) => new Date(m.notBefore! * 1000).toISOString().slice(11, 16))
      );
    // İstanbul 06:45 = 03:45Z, 12:00 = 09:00Z.
    expect(minutes()).toEqual(new Set(["03:45", "09:00"]));

    resetQstashMock();
    await db.queueWake.deleteMany();
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "");
    await syncQueueWakes();
    expect(minutes()).toEqual(new Set(["09:00"]));
  });

  it("uyandırma senkronu YouTube'u kendi günlerinde kurar; günsüz YouTube'a uyandırma yok", async () => {
    // Instagram yalnız Pazartesi 12:00, YouTube yalnız Cumartesi 06:45.
    const { client } = await seedYoutube({ ytSlot: "06:45", igDays: [1], ytDays: [6] });
    await db.publishSettings.update({ where: { clientId: client.id }, data: { slots: ["12:00"] } });
    const wakes = () =>
      qstashMock.published
        .filter((m) => m.notBefore)
        .map((m) => {
          const at = new Date(m.notBefore! * 1000);
          const day = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Istanbul", weekday: "short" }).format(at);
          return `${day} ${at.toISOString().slice(11, 16)}`;
        });

    await syncQueueWakes();
    // 6 günlük ufukta her gün en fazla bir kez görünür; hangisinin düştüğü
    // bugüne bağlı, ama gün–saat eşleşmesi değişmez.
    for (const wake of wakes()) expect(["Mon 09:00", "Sat 03:45"]).toContain(wake);
    expect(wakes().some((w) => w.startsWith("Sat")) || wakes().some((w) => w.startsWith("Mon"))).toBe(true);

    resetQstashMock();
    await db.queueWake.deleteMany();
    await db.platformSchedule.updateMany({ where: { clientId: client.id }, data: { days: [] } });
    await syncQueueWakes();
    for (const wake of wakes()) expect(wake).toBe("Mon 09:00");
  });
});

describe("tick — TikTok slotu (V13d)", () => {
  async function seedTiktok() {
    vi.stubEnv("TIKTOK_CLIENT_KEY", "tk");
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "ts");
    const agency = await createAgency();
    const client = await createInstagramClient(agency.id);
    const { slot, slotAt } = slotMinutesAgo(5);
    await createPublishSettings(client.id, { slots: ["03:17"] });
    // Instagram yayın yapamıyor → TikTok yeni videoyu da alabilir.
    await db.client.update({ where: { id: client.id }, data: { instagramTokenExpiry: new Date(Date.now() - 1000) } });
    await db.clientChannel.create({
      data: { clientId: client.id, platform: "tiktok", refreshToken: "enc:v1:x", connectedAt: new Date("2026-01-01T00:00:00Z") },
    });
    await db.platformSchedule.create({
      data: { clientId: client.id, platform: "tiktok", slots: [slot], enabled: true },
    });
    return { agency, client, slotAt };
  }

  /** Son 24 saatte TikTok'a gitmiş `n` video (her biri ayrı post: UNIQUE postId+platform). */
  async function sentToTiktok(agencyId: string, clientId: string, n: number, at: Date) {
    for (let i = 0; i < n; i += 1) {
      const post = await createQueuePost(agencyId, clientId);
      await db.postPublication.create({
        data: { postId: post.id, clientId, platform: "tiktok", status: "published", slotAt: at, publishedAt: at },
      });
    }
  }

  it("videoyu TikTok'a ayırır ve işçiyi tetikler", async () => {
    const { agency, client } = await seedTiktok();
    const post = await createQueuePost(agency.id, client.id);

    const body = await (await POST(slotWake())).json();

    expect(body.platformQueued).toBe(1);
    expect(await db.postPublication.findFirstOrThrow({ where: { clientId: client.id } })).toMatchObject({
      postId: post.id,
      platform: "tiktok",
      status: "claimed",
    });
  });

  // TikTok 24 saatte en fazla 5 bekleyen taslak kabul ediyor; altıncıyı denemek
  // 403 alırdı. Slot boş geçer, video seçilmez.
  it("son 24 saatte 5 taslak gittiyse slot boş, video harcanmaz", async () => {
    const { agency, client, slotAt } = await seedTiktok();
    await sentToTiktok(agency.id, client.id, 5, new Date(slotAt.getTime() - 3 * 60 * 60 * 1000));
    const fresh = await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    const run = await db.slotRun.findFirstOrThrow({ where: { clientId: client.id, platform: "tiktok" } });
    expect(run).toMatchObject({ outcome: "empty" });
    expect(run.detail).toContain("5 taslak");
    expect(await db.postPublication.count({ where: { postId: fresh.id } })).toBe(0);
  });

  it("5 taslak 24 saatten eskiyse sınır işlemez", async () => {
    const { agency, client, slotAt } = await seedTiktok();
    await sentToTiktok(agency.id, client.id, 5, new Date(slotAt.getTime() - 25 * 60 * 60 * 1000));
    await createQueuePost(agency.id, client.id);

    const body = await (await POST(slotWake())).json();

    expect(body.platformQueued).toBe(1);
  });

  it("TikTok env'i yoksa slot hiç üretilmez", async () => {
    const { agency, client } = await seedTiktok();
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "");
    await createQueuePost(agency.id, client.id);

    await POST(slotWake());

    expect(await db.slotRun.count({ where: { clientId: client.id, platform: "tiktok" } })).toBe(0);
  });
});
