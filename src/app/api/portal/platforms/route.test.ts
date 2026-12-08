import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@upstash/qstash", async () => (await import("@tests/helpers/qstash")).qstashModule());
import { db } from "@/lib/db";
import { resetRateLimiter } from "@/lib/rate-limit";
import { createAgency, createClient, resetDb } from "@tests/helpers/db";
import { createClientUser, portalCookie, portalRequest } from "@tests/helpers/portal";
import { resetQstashMock } from "@tests/helpers/qstash";
import { GET, PUT } from "./route";

let clientId: string;
let cookie: string;

beforeEach(async () => {
  await resetDb();
  resetRateLimiter();
  resetQstashMock();
  vi.stubEnv("YOUTUBE_CLIENT_ID", "cid");
  vi.stubEnv("YOUTUBE_CLIENT_SECRET", "csecret");
  const agency = await createAgency();
  clientId = (await createClient(agency.id)).id;
  cookie = portalCookie(await createClientUser(clientId));
});
afterEach(() => vi.unstubAllEnvs());

const put = (body: unknown, origin = "http://localhost") =>
  PUT(portalRequest("/api/portal/platforms", { method: "PUT", cookie, body, origin }));

describe("/api/portal/platforms", () => {
  it("GET: kayıt yokken saat yok, günler her gün önerilir; token dışarı çıkmaz", async () => {
    await db.clientChannel.create({
      data: { clientId, platform: "youtube", refreshToken: "enc:v1:SECRET", displayName: "Kanal" },
    });
    const res = await GET(portalRequest("/api/portal/platforms", { cookie }));
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    const { platforms } = JSON.parse(text);
    expect(platforms).toEqual([
      expect.objectContaining({ platform: "youtube", configured: true, status: "connected", displayName: "Kanal", days: [1, 2, 3, 4, 5, 6, 7], slots: [], maxSlots: 6 }),
      expect.objectContaining({ platform: "tiktok", configured: false, connectable: true, status: null, maxSlots: 5 }),
    ]);
  });

  it("PUT: günleri ve saatleri yazar; `enabled` ikisinden türetilir", async () => {
    const res = await put({ platform: "youtube", days: [6, 7], slots: ["13:00", "10:00"] });
    expect(res.status).toBe(200);
    expect(await db.platformSchedule.findFirstOrThrow({ where: { clientId } })).toMatchObject({
      days: [6, 7],
      slots: ["10:00", "13:00"],
      enabled: true,
    });
    expect((await res.json()).platforms[0]).toMatchObject({ days: [6, 7], slots: ["10:00", "13:00"] });
  });

  it("PUT: gün seçilmeyince takvim kapalı (`enabled` false), saatler korunur", async () => {
    await put({ platform: "youtube", days: [1], slots: ["10:00"] });
    const res = await put({ platform: "youtube", days: [], slots: ["10:00"] });
    expect(res.status).toBe(200);
    expect(await db.platformSchedule.findFirstOrThrow({ where: { clientId } })).toMatchObject({
      days: [],
      slots: ["10:00"],
      enabled: false,
    });
  });

  it("PUT: YouTube kota sınırını aşan saat sayısı 400", async () => {
    vi.stubEnv("YOUTUBE_DAILY_UPLOAD_LIMIT", "2");
    const res = await put({ platform: "youtube", days: [1], slots: ["08:00", "10:00", "12:00"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ field: "slots" });
  });

  it("oturumsuz 401, yabancı origin 403", async () => {
    expect((await GET(portalRequest("/api/portal/platforms"))).status).toBe(401);
    expect((await put({ platform: "youtube", days: [], slots: [] }, "https://evil.example")).status).toBe(403);
  });

  it("başka müşterinin satırına yazmaz", async () => {
    const other = await createClient((await createAgency()).id);
    await put({ platform: "youtube", days: [1], slots: ["10:00"] });
    expect(await db.platformSchedule.count({ where: { clientId: other.id } })).toBe(0);
  });
});
