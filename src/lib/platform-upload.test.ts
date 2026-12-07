import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/youtube", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/youtube")>();
  return {
    ...actual,
    refreshAccessToken: vi.fn(),
    startUpload: vi.fn(),
    queryUpload: vi.fn(),
    uploadChunk: vi.fn(),
  };
});
vi.mock("@/lib/storage-r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage-r2")>();
  return { ...actual, headObject: vi.fn(), getObjectRange: vi.fn() };
});
// Dikey çevirme kendi testinde (video-vertical.test.ts, gerçek ffmpeg); burada
// yalnızca işçinin hangi anahtarı okuduğu sınanıyor.
vi.mock("@/lib/video-vertical", () => ({
  youtubeSourceKey: vi.fn(async (videoKey: string) => ({ key: videoKey, converted: false })),
}));
vi.mock("@/lib/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email")>();
  return { ...actual, sendAgencyNoticeEmail: vi.fn(async () => ({ sent: true })) };
});
vi.mock("@/lib/push", () => ({
  notifyClientUsers: vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 })),
}));
vi.mock("@upstash/qstash", async () => (await import("@tests/helpers/qstash")).qstashModule());

import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { sendAgencyNoticeEmail } from "@/lib/email";
import { getObjectRange, headObject } from "@/lib/storage-r2";
import {
  STALE_UPLOADING_MS,
  UPLOAD_DEADLINE_MS,
  runPlatformUpload,
  sweepPlatformUploads,
} from "@/lib/platform-upload";
import {
  UPLOAD_CHUNK_BYTES,
  YouTubeError,
  queryUpload,
  refreshAccessToken,
  startUpload,
  uploadChunk,
} from "@/lib/youtube";
import { youtubeSourceKey } from "@/lib/video-vertical";
import { createAgency, createClient, resetDb } from "@tests/helpers/db";
import { createPortalPost } from "@tests/helpers/portal";
import { qstashMock, resetQstashMock } from "@tests/helpers/qstash";

const MB = 1024 * 1024;
const SLOT = new Date("2026-12-10T07:00:00Z");

let clientId: string;
let postId: string;

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  resetQstashMock();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("APP_URL", "https://app.example");
  vi.stubEnv("QSTASH_TOKEN", "t");
  const agency = await createAgency();
  clientId = (await createClient(agency.id)).id;
  postId = (await createPortalPost(agency.id, clientId, { caption: "Make mi do mu?\n#ingilizce" })).id;
  await db.clientChannel.create({
    data: { clientId, platform: "youtube", refreshToken: encryptSecret("1//refresh") },
  });
  await db.slotRun.create({ data: { clientId, slotAt: SLOT, platform: "youtube", postId } });
  vi.mocked(refreshAccessToken).mockResolvedValue("ya29.access");
  vi.mocked(headObject).mockResolvedValue({ size: 20 * MB, contentType: "video/mp4" });
  vi.mocked(getObjectRange).mockImplementation(async (_k, start, end) => new Uint8Array(end - start + 1));
  vi.mocked(startUpload).mockResolvedValue("https://upload.example/s1");
});

function publication(over: Partial<{ status: "claimed" | "uploading"; uploadUri: string; attempts: number; updatedAt: Date }> = {}) {
  return db.postPublication.create({
    data: {
      postId,
      clientId,
      platform: "youtube",
      status: over.status ?? "claimed",
      slotAt: SLOT,
      uploadUri: over.uploadUri ?? null,
      attempts: over.attempts ?? 0,
      ...(over.updatedAt ? { updatedAt: over.updatedAt } : {}),
    },
  });
}

/** Her parçada ilerler, sonuncuda video kimliği döner. */
function chunksSucceed(size = 20 * MB) {
  vi.mocked(uploadChunk).mockImplementation(async ({ start, bytes }) => {
    const next = start + bytes.length;
    return next >= size ? { done: true, videoId: "vid123" } : { done: false, nextByte: next };
  });
}

const row = (id: string) => db.postPublication.findUnique({ where: { id } });
const slotRun = () => db.slotRun.findFirstOrThrow({ where: { platform: "youtube" } });

describe("runPlatformUpload — mutlu yol", () => {
  it("oturum açar, adresi baytlardan ÖNCE yazar, 8 MiB'lik parçalarla yükler", async () => {
    const pub = await publication();
    let uriAtFirstChunk: string | null | undefined;
    vi.mocked(uploadChunk).mockImplementation(async ({ start, bytes }) => {
      if (start === 0) uriAtFirstChunk = (await row(pub.id))?.uploadUri;
      const next = start + bytes.length;
      return next >= 20 * MB ? { done: true, videoId: "vid123" } : { done: false, nextByte: next };
    });

    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(uriAtFirstChunk).toBe("https://upload.example/s1");
    expect(vi.mocked(uploadChunk)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(getObjectRange).mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [0, UPLOAD_CHUNK_BYTES - 1],
      [UPLOAD_CHUNK_BYTES, 2 * UPLOAD_CHUNK_BYTES - 1],
      [2 * UPLOAD_CHUNK_BYTES, 20 * MB - 1],
    ]);
    expect(vi.mocked(startUpload).mock.calls[0][0]).toMatchObject({ title: "Make mi do mu?", size: 20 * MB });
    expect(await row(pub.id)).toMatchObject({ status: "published", externalId: "vid123", uploadUri: null });
    expect(await slotRun()).toMatchObject({ outcome: "published" });
  });

  it("kare video: 9:16'ya çevrilmiş kopyanın baytlarını yükler, hashtag'ler etiket olur", async () => {
    const pub = await publication();
    const post = await db.post.findUniqueOrThrow({ where: { id: postId } });
    const derived = post.videoKey!.replace(/\.mp4$/, ".dikey.mp4");
    vi.mocked(youtubeSourceKey).mockResolvedValueOnce({ key: derived, converted: true });
    chunksSucceed();

    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(youtubeSourceKey).mock.calls[0]).toEqual([
      post.videoKey,
      expect.objectContaining({ resume: false }),
    ]);
    expect(vi.mocked(headObject)).toHaveBeenCalledWith(derived);
    expect(new Set(vi.mocked(getObjectRange).mock.calls.map((c) => c[0]))).toEqual(new Set([derived]));
    expect(vi.mocked(startUpload).mock.calls[0][0]).toMatchObject({ tags: ["ingilizce"] });
  });

  it("açık oturumla devam ederken çevirme kararı değişmez (resume)", async () => {
    const pub = await publication({ status: "uploading", uploadUri: "https://upload.example/s1", updatedAt: new Date(0) });
    vi.mocked(queryUpload).mockResolvedValue({ done: true, videoId: "vid9" });

    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(youtubeSourceKey).mock.calls[0][1]).toMatchObject({ resume: true });
  });

  it("yarıda kalmış yükleme: YouTube 'tamam' diyorsa yeniden yüklemez", async () => {
    const pub = await publication({
      status: "uploading",
      uploadUri: "https://upload.example/old",
      updatedAt: new Date(Date.now() - STALE_UPLOADING_MS - 60_000),
    });
    vi.mocked(queryUpload).mockResolvedValue({ done: true, videoId: "vidOld" });

    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(startUpload)).not.toHaveBeenCalled();
    expect(vi.mocked(uploadChunk)).not.toHaveBeenCalled();
    expect(await row(pub.id)).toMatchObject({ externalId: "vidOld" });
  });

  it("kaldığı bayttan devam eder", async () => {
    const pub = await publication({ uploadUri: "https://upload.example/old" });
    vi.mocked(queryUpload).mockResolvedValue({ done: false, nextByte: 16 * MB });
    chunksSucceed();
    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(uploadChunk)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(uploadChunk).mock.calls[0][0].start).toBe(16 * MB);
  });

  it("oturum düşmüşse baştan açar", async () => {
    const pub = await publication({ uploadUri: "https://upload.example/old" });
    vi.mocked(queryUpload).mockRejectedValue(new YouTubeError("session", "x", 404));
    chunksSucceed();
    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(startUpload)).toHaveBeenCalledTimes(1);
  });
});

describe("runPlatformUpload — sahiplenme", () => {
  it("taze uploading başka bir denemenin: dokunmaz", async () => {
    const pub = await publication({ status: "uploading" });
    expect(await runPlatformUpload(pub.id)).toBe("busy");
    expect(vi.mocked(refreshAccessToken)).not.toHaveBeenCalled();
  });

  it("silinmiş satır: missing", async () => {
    expect(await runPlatformUpload("yok")).toBe("missing");
  });

  it("aynı mesaj iki kez gelirse tek yükleme", async () => {
    const pub = await publication();
    chunksSucceed();
    const [a, b] = await Promise.all([runPlatformUpload(pub.id), runPlatformUpload(pub.id)]);
    expect([a, b].sort()).toEqual(["busy", "published"]);
    expect(vi.mocked(startUpload)).toHaveBeenCalledTimes(1);
  });
});

describe("runPlatformUpload — hatalar", () => {
  it("izin geri alınmış: kanal kopar, video harcanmaz (satır silinir)", async () => {
    const pub = await publication();
    vi.mocked(refreshAccessToken).mockRejectedValue(new YouTubeError("auth", "invalid_grant", 400));
    expect(await runPlatformUpload(pub.id)).toBe("released");
    expect(await row(pub.id)).toBeNull();
    expect((await db.clientChannel.findFirstOrThrow({ where: { clientId } })).status).toBe("revoked");
    expect(await slotRun()).toMatchObject({ outcome: "failed" });
  });

  it("kanal bağlı değil: video harcanmaz", async () => {
    await db.clientChannel.updateMany({ data: { status: "revoked", refreshToken: null } });
    const pub = await publication();
    expect(await runPlatformUpload(pub.id)).toBe("released");
    expect(await row(pub.id)).toBeNull();
  });

  it("kota: failed ama deneme sayılmaz, slot boş", async () => {
    const pub = await publication();
    vi.mocked(startUpload).mockRejectedValue(new YouTubeError("quota", "YouTube yükleme oturumu: HTTP 403 (quotaExceeded)", 403));
    expect(await runPlatformUpload(pub.id)).toBe("quota");
    expect(await row(pub.id)).toMatchObject({ status: "failed", attempts: 0 });
    expect(await slotRun()).toMatchObject({ outcome: "empty" });
  });

  it("kalıcı red: failed_permanent + ajansa bildirim", async () => {
    const pub = await publication();
    vi.mocked(startUpload).mockRejectedValue(new YouTubeError("permanent", "HTTP 400 (invalidTitle)", 400));
    expect(await runPlatformUpload(pub.id)).toBe("failed_permanent");
    expect(await row(pub.id)).toMatchObject({ status: "failed_permanent" });
    expect(vi.mocked(sendAgencyNoticeEmail)).toHaveBeenCalledWith(expect.objectContaining({ event: "platform_notice" }));
  });

  it("geçici hata: 3. denemeye kadar claimed + retry, sonra failed", async () => {
    const pub = await publication();
    vi.mocked(startUpload).mockRejectedValue(new YouTubeError("transient", "HTTP 503", 503));
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", attempts: 1 });
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(await runPlatformUpload(pub.id)).toBe("failed");
    expect(await row(pub.id)).toMatchObject({ status: "failed", attempts: 3 });
    expect(await slotRun()).toMatchObject({ outcome: "failed" });
  });

  it("süre dolarsa kaldığı yeri bırakıp kendine devam mesajı atar", async () => {
    const pub = await publication();
    chunksSucceed();
    let t = 0;
    const clock = () => {
      t += UPLOAD_DEADLINE_MS / 2 + 1; // ilk parça sığar, ikincisinden önce süre dolar
      return t;
    };
    expect(await runPlatformUpload(pub.id, clock)).toBe("continue");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", uploadUri: "https://upload.example/s1" });
    expect(qstashMock.published.map((m) => m.url)).toEqual([`https://app.example/api/platform/upload/${pub.id}`]);
  });

  it("dosyası silinmiş video kalıcı başarısız", async () => {
    await db.post.update({ where: { id: postId }, data: { videoKey: null } });
    const pub = await publication();
    expect(await runPlatformUpload(pub.id)).toBe("failed_permanent");
  });
});

describe("sweepPlatformUploads", () => {
  it("kayıp mesajı ve ölü denemeyi yeniden kuyruğa atar", async () => {
    const lost = await publication({ updatedAt: new Date(Date.now() - 3 * 60_000) });
    const fresh = await db.postPublication.create({
      data: { postId: (await createPortalPost((await createAgency()).id, clientId)).id, clientId, platform: "youtube", slotAt: SLOT },
    });
    expect(await sweepPlatformUploads()).toBe(1);
    expect(qstashMock.published.map((m) => m.url)).toEqual([`https://app.example/api/platform/upload/${lost.id}`]);
    expect(qstashMock.published[0].deduplicationId).toMatch(/^pub-/);
    expect((await row(fresh.id))?.status).toBe("claimed");
  });

  it("bayat uploading claimed'a çekilir", async () => {
    const dead = await publication({ status: "uploading", updatedAt: new Date(Date.now() - STALE_UPLOADING_MS - 60_000) });
    await sweepPlatformUploads();
    expect((await row(dead.id))?.status).toBe("claimed");
  });

  it("sonuçsuz kalmış YouTube SlotRun'ı yayın kaydından kapatır", async () => {
    await db.slotRun.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 60 * 60_000) } });
    await db.postPublication.create({
      data: { postId, clientId, platform: "youtube", slotAt: SLOT, status: "published", publishedAt: new Date() },
    });
    await sweepPlatformUploads();
    expect(await slotRun()).toMatchObject({ outcome: "published" });
  });
});
