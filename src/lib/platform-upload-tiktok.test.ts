import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * V13d — yükleme işçisinin TikTok dalı. TikTok uçları sahte (`@/lib/tiktok`
 * içinden yalnızca ağa çıkanlar); kilitli token yenilemesi (`channels.ts`)
 * ve durum makinesi gerçek Postgres'e karşı.
 */
vi.mock("@/lib/tiktok", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tiktok")>();
  return {
    ...actual,
    refreshTiktokTokens: vi.fn(),
    initInboxUpload: vi.fn(),
    putChunk: vi.fn(),
    fetchPostStatus: vi.fn(),
    revokeTiktokToken: vi.fn(async () => true),
  };
});
vi.mock("@/lib/storage-r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage-r2")>();
  return { ...actual, headObject: vi.fn(), getObjectRange: vi.fn() };
});
vi.mock("@/lib/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email")>();
  return { ...actual, sendAgencyNoticeEmail: vi.fn(async () => ({ sent: true })) };
});
vi.mock("@/lib/push", () => ({
  notifyClientUsers: vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 })),
}));
vi.mock("@/lib/alerts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/alerts")>();
  return { ...actual, sendAlert: vi.fn(async () => {}) };
});
vi.mock("@upstash/qstash", async () => (await import("@tests/helpers/qstash")).qstashModule());

import { db } from "@/lib/db";
import { sendAlert } from "@/lib/alerts";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { sendAgencyNoticeEmail } from "@/lib/email";
import { notifyClientUsers } from "@/lib/push";
import { getObjectRange, headObject } from "@/lib/storage-r2";
import {
  TIKTOK_CONFIRM_TIMEOUT_MS,
  TIKTOK_STATUS_DELAY_S,
  UPLOAD_DEADLINE_MS,
  runPlatformUpload,
} from "@/lib/platform-upload";
import {
  TIKTOK_CHUNK,
  TikTokError,
  TikTokIncompleteChunkError,
  classifyFailReason,
  fetchPostStatus,
  initInboxUpload,
  putChunk,
  refreshTiktokTokens,
} from "@/lib/tiktok";
import { createAgency, createClient, resetDb } from "@tests/helpers/db";
import { createPortalPost } from "@tests/helpers/portal";
import { qstashMock, resetQstashMock } from "@tests/helpers/qstash";

const MB = 1024 * 1024;
const SLOT = new Date("2026-12-10T07:00:00Z");
const CAPTION = "\"Sana imreniyorum.\" cümlesini İngilizce'ye çeviriyoruz.\n#ingilizce";

let clientId: string;
let postId: string;

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  resetQstashMock();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("APP_URL", "https://app.example");
  vi.stubEnv("QSTASH_TOKEN", "t");
  vi.stubEnv("TIKTOK_CLIENT_KEY", "tk");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "ts");
  const agency = await createAgency();
  clientId = (await createClient(agency.id)).id;
  postId = (await createPortalPost(agency.id, clientId, { caption: CAPTION })).id;
  await db.clientChannel.create({
    data: { clientId, platform: "tiktok", refreshToken: encryptSecret("rft.1") },
  });
  await db.slotRun.create({ data: { clientId, slotAt: SLOT, platform: "tiktok", postId } });
  let seq = 1;
  vi.mocked(refreshTiktokTokens).mockImplementation(async () => {
    seq += 1;
    return { accessToken: `act.${seq}`, refreshToken: `rft.${seq}`, openId: "oid", scopes: [] };
  });
  vi.mocked(headObject).mockResolvedValue({ size: 40 * MB, contentType: "video/mp4" });
  vi.mocked(getObjectRange).mockImplementation(async (_k, start, end) => new Uint8Array(end - start + 1));
  vi.mocked(initInboxUpload).mockResolvedValue({ publishId: "v_inbox_file~1", uploadUrl: "https://open-upload.example/u1" });
  vi.mocked(putChunk).mockImplementation(async ({ start, bytes, size }) => start + bytes.length >= size);
});

function publication(
  over: Partial<{ status: "claimed" | "uploading"; externalId: string; uploadUri: string; attempts: number }> = {}
) {
  return db.postPublication.create({
    data: {
      postId,
      clientId,
      platform: "tiktok",
      status: over.status ?? "claimed",
      slotAt: SLOT,
      externalId: over.externalId ?? null,
      uploadUri: over.uploadUri ?? null,
      attempts: over.attempts ?? 0,
    },
  });
}

const row = (id: string) => db.postPublication.findUnique({ where: { id } });
const slotRun = () => db.slotRun.findFirstOrThrow({ where: { platform: "tiktok" } });

describe("TikTok — gönderim", () => {
  it("1. koşu: publish_id ve upload_url baytlardan ÖNCE yazılır, parçalar sırayla gider, sonuç 1 dk sonra sorulur", async () => {
    const pub = await publication();
    let atFirstChunk: { externalId: string | null; uploadUri: string | null } | null = null;
    vi.mocked(putChunk).mockImplementation(async ({ start, bytes, size }) => {
      if (start === 0) atFirstChunk = await row(pub.id);
      return start + bytes.length >= size;
    });

    expect(await runPlatformUpload(pub.id)).toBe("continue");
    expect(atFirstChunk).toMatchObject({ externalId: "v_inbox_file~1", uploadUri: "https://open-upload.example/u1" });
    // 40 MB, 16 MB'lık parça: ⌊40/16⌋ = 2 parça, son parça artanı alır.
    expect(vi.mocked(initInboxUpload).mock.calls[0][0]).toMatchObject({
      size: 40 * MB,
      plan: { chunkSize: TIKTOK_CHUNK, totalChunks: 2 },
    });
    expect(vi.mocked(getObjectRange).mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [0, TIKTOK_CHUNK - 1],
      [TIKTOK_CHUNK, 40 * MB - 1],
    ]);
    // Baytlar gitti: uploadUri boşaldı, sıra bırakıldı, gecikmeli durum mesajı.
    expect(await row(pub.id)).toMatchObject({ status: "claimed", externalId: "v_inbox_file~1", uploadUri: null });
    expect(qstashMock.published).toEqual([
      expect.objectContaining({ url: `https://app.example/api/platform/upload/${pub.id}`, delay: TIKTOK_STATUS_DELAY_S }),
    ]);
    expect((await slotRun()).outcome).toBeNull();
    // Refresh token döndü ve yenisi yazıldı.
    const channel = await db.clientChannel.findFirstOrThrow({ where: { clientId } });
    expect(decryptSecret(channel.refreshToken!)).toBe("rft.2");
  });

  // Dikey çevirme 2026-12-08'de kapatıldı: TikTok'a da özgün dosya gider.
  it("video özgün dosyasıyla gider", async () => {
    const pub = await publication();
    const post = await db.post.findUniqueOrThrow({ where: { id: postId } });
    await runPlatformUpload(pub.id);
    expect(vi.mocked(headObject)).toHaveBeenCalledWith(post.videoKey);
    expect(new Set(vi.mocked(getObjectRange).mock.calls.map((c) => c[0]))).toEqual(new Set([post.videoKey]));
  });

  it("2. koşu: taslak gelen kutusunda → gönderildi, slot kapanır, açıklama bildirimi gider", async () => {
    const pub = await publication({ externalId: "v_inbox_file~1" });
    vi.mocked(fetchPostStatus).mockResolvedValue({ state: "delivered" });

    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(initInboxUpload)).not.toHaveBeenCalled();
    expect(await row(pub.id)).toMatchObject({ status: "published", externalId: "v_inbox_file~1" });
    expect(await slotRun()).toMatchObject({ outcome: "published" });
    expect(vi.mocked(notifyClientUsers)).toHaveBeenCalledWith(
      clientId,
      expect.objectContaining({ title: "TikTok'ta taslağın hazır", url: `/portal/video/${postId}` })
    );
  });

  it("hâlâ işleniyor: bir dakika sonra yeniden sorar", async () => {
    const pub = await publication({ externalId: "v_inbox_file~1" });
    vi.mocked(fetchPostStatus).mockResolvedValue({ state: "processing", uploadedBytes: 40 * MB });
    // Saat açıkça verilir: gerçek saatle bu test SLOT'tan bir saat sonra
    // (2026-12-10 08:00) zaman aşımı dalına düşüp kendiliğinden kırmızıya döndü.
    const soon = () => SLOT.getTime() + 60_000;
    expect(await runPlatformUpload(pub.id, soon)).toBe("continue");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", externalId: "v_inbox_file~1" });
    expect(qstashMock.published[0]).toMatchObject({ delay: TIKTOK_STATUS_DELAY_S });
  });

  it("bir saat sonra hâlâ işleniyorsa takılmış sayılır: yeniden denemeye düşer", async () => {
    const pub = await publication({ externalId: "v_inbox_file~1" });
    vi.mocked(fetchPostStatus).mockResolvedValue({ state: "processing", uploadedBytes: null });
    const late = () => SLOT.getTime() + TIKTOK_CONFIRM_TIMEOUT_MS + 60_000;
    expect(await runPlatformUpload(pub.id, late)).toBe("retry");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", attempts: 1, externalId: null });
  });

  it("yarıda kalmış yükleme (upload_url duruyor, taslak yok): yeni gönderim açar", async () => {
    const pub = await publication({ externalId: "v_inbox_file~eski", uploadUri: "https://open-upload.example/eski" });
    vi.mocked(fetchPostStatus).mockResolvedValue({ state: "processing", uploadedBytes: 16 * MB });
    expect(await runPlatformUpload(pub.id)).toBe("continue");
    expect(vi.mocked(initInboxUpload)).toHaveBeenCalledTimes(1);
    expect(await row(pub.id)).toMatchObject({ externalId: "v_inbox_file~1", uploadUri: null });
  });

  it("yarıda kalmış sanılan ama TikTok'a ulaşmış gönderim: ikinci taslak açılmaz", async () => {
    const pub = await publication({ externalId: "v_inbox_file~eski", uploadUri: "https://open-upload.example/eski" });
    vi.mocked(fetchPostStatus).mockResolvedValue({ state: "delivered" });
    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(vi.mocked(initInboxUpload)).not.toHaveBeenCalled();
    expect(vi.mocked(putChunk)).not.toHaveBeenCalled();
  });

  it("süre dolarsa gönderimi bırakıp kendine devam mesajı atar", async () => {
    const pub = await publication();
    let t = 0;
    const clock = () => {
      t += UPLOAD_DEADLINE_MS / 2 + 1; // gönderim açılır, ilk parçadan önce süre dolar
      return t;
    };
    expect(await runPlatformUpload(pub.id, clock)).toBe("continue");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", uploadUri: "https://open-upload.example/u1" });
    expect(qstashMock.published[0].delay).toBeUndefined();
  });
});

describe("TikTok — hatalar", () => {
  it("5 taslak sınırı: video harcanmaz (deneme sayılmaz), slot boş", async () => {
    const pub = await publication();
    vi.mocked(initInboxUpload).mockRejectedValue(
      new TikTokError("quota", "TikTok yükleme başlatma: HTTP 403 (spam_risk_too_many_pending_share)", 403)
    );
    expect(await runPlatformUpload(pub.id)).toBe("quota");
    expect(await row(pub.id)).toMatchObject({ status: "failed", attempts: 0, externalId: null });
    expect(await slotRun()).toMatchObject({ outcome: "empty" });
  });

  it("biçim reddi (fail_reason): kalıcı, ajansa bildirim", async () => {
    const pub = await publication({ externalId: "v_inbox_file~1" });
    vi.mocked(fetchPostStatus).mockResolvedValue({
      state: "failed",
      error: classifyFailReason("file_format_check_failed"),
    });
    expect(await runPlatformUpload(pub.id)).toBe("failed_permanent");
    expect(await row(pub.id)).toMatchObject({ status: "failed_permanent", externalId: null });
    expect(vi.mocked(sendAgencyNoticeEmail)).toHaveBeenCalledWith(expect.objectContaining({ event: "platform_notice" }));
  });

  it("TikTok'un iç hatası: yeniden denenir, eski gönderim unutulur", async () => {
    const pub = await publication({ externalId: "v_inbox_file~1" });
    vi.mocked(fetchPostStatus).mockResolvedValue({ state: "failed", error: classifyFailReason("internal") });
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", attempts: 1, externalId: null });
  });

  it("refresh token ölmüş: kanal kopar, video harcanmaz", async () => {
    const pub = await publication();
    vi.mocked(refreshTiktokTokens).mockRejectedValue(new TikTokError("auth", "TikTok token yenileme: HTTP 400 (invalid_grant)", 400));
    expect(await runPlatformUpload(pub.id)).toBe("released");
    expect(await row(pub.id)).toBeNull();
    expect((await db.clientChannel.findFirstOrThrow({ where: { clientId } })).status).toBe("revoked");
  });

  it("kanal bağlı değil: video harcanmaz", async () => {
    await db.clientChannel.updateMany({ data: { status: "revoked", refreshToken: null } });
    const pub = await publication();
    expect(await runPlatformUpload(pub.id)).toBe("released");
    expect(await row(pub.id)).toBeNull();
    expect(vi.mocked(refreshTiktokTokens)).not.toHaveBeenCalled();
  });

  it("baytlar gittikten sonra kanal koptu: taslak gönderilmiş sayılır, video havuza dönmez", async () => {
    await db.clientChannel.updateMany({ data: { status: "revoked", refreshToken: null } });
    const pub = await publication({ externalId: "v_inbox_file~1" });
    expect(await runPlatformUpload(pub.id)).toBe("published");
    expect(await row(pub.id)).toMatchObject({ status: "published" });
    expect(vi.mocked(notifyClientUsers)).not.toHaveBeenCalled();
  });

  it("geçici hata: claimed + retry", async () => {
    const pub = await publication();
    vi.mocked(putChunk).mockRejectedValue(new TikTokError("transient", "TikTok parça yükleme: HTTP 503", 503));
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    // Ağ hatasında publish_id kalır: gönderim TikTok'a ulaşmış olabilir.
    expect(await row(pub.id)).toMatchObject({ status: "claimed", attempts: 1, externalId: "v_inbox_file~1" });
  });

  // 2026-12-20: 16,4 sn'lik videonun taslağı 4,6 sn çıktı — TikTok'taki kopya
  // kaynağın ilk ~8,5 MB'ı kadardı. Kısa dilim TikTok'a hiç gitmemeli.
  it("R2 dilimi kısa okunursa parça gönderilmez, gönderim unutulup yeniden denenir", async () => {
    const pub = await publication();
    vi.mocked(getObjectRange).mockImplementation(async (_k, start, end) =>
      new Uint8Array(start === 0 ? Math.floor((end - start + 1) / 2) : end - start + 1)
    );
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(vi.mocked(putChunk)).not.toHaveBeenCalled();
    expect(await row(pub.id)).toMatchObject({ status: "claimed", attempts: 1, externalId: null, uploadUri: null });
  });

  // Eksik parça yalnızca ara parçada (206) fark edilir: 201'de TikTok taslağı
  // işlemeye başlamıştır ve `putChunk` onun başlığına bakmaz.
  it("TikTok ara parçayı eksik aldıysa gönderim unutulur, yeniden deneme yenisini açar", async () => {
    const pub = await publication();
    vi.mocked(putChunk).mockImplementation(async ({ start }) => {
      if (start === 0) throw new TikTokIncompleteChunkError("TikTok parçanın tamamını almadı: 5/16777216 bayt (HTTP 206)", 206);
      return true;
    });
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(await row(pub.id)).toMatchObject({ status: "claimed", attempts: 1, externalId: null, uploadUri: null });

    // Yeniden deneme eski publish_id'yi sormaz, yeni gönderim açar.
    vi.mocked(putChunk).mockImplementation(async ({ start, bytes, size }) => start + bytes.length >= size);
    vi.mocked(initInboxUpload).mockResolvedValue({ publishId: "v_inbox_file~2", uploadUrl: "https://open-upload.example/u2" });
    expect(await runPlatformUpload(pub.id)).toBe("continue");
    expect(vi.mocked(fetchPostStatus)).not.toHaveBeenCalled();
    expect(await row(pub.id)).toMatchObject({ externalId: "v_inbox_file~2", uploadUri: null });
  });

  // 2026-12-20/21 kesintisinin işçi tarafı: her deneme ilk parçada düştü,
  // üçüncüsünde satır `failed` oldu ve video TikTok'a bir daha seçilmedi.
  // Bu dal eskiden sessizdi; artık operatör uyarılır.
  it("üç deneme de eksik parçayla düşerse failed olur ve operatör uyarılır", async () => {
    const pub = await publication();
    vi.mocked(putChunk).mockRejectedValue(
      new TikTokIncompleteChunkError("TikTok parçanın tamamını almadı: 5/16777216 bayt (HTTP 206)", 206)
    );
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(await runPlatformUpload(pub.id)).toBe("retry");
    expect(vi.mocked(sendAlert)).not.toHaveBeenCalled();
    expect(await runPlatformUpload(pub.id)).toBe("failed");
    expect(await row(pub.id)).toMatchObject({ status: "failed", attempts: 3, externalId: null, uploadUri: null });
    expect(await slotRun()).toMatchObject({ outcome: "failed" });
    expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendAlert)).toHaveBeenCalledWith(
      expect.stringContaining("platform-upload:failed:tiktok"),
      "TikTok yüklemesi 3 denemede başarısız",
      expect.objectContaining({ postId })
    );
  });
});
