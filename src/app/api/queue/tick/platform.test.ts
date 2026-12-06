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
import { resetQstashMock } from "@tests/helpers/qstash";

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
