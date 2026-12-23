import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TIKTOK_CHUNK,
  TIKTOK_MIN_CHUNK,
  TikTokError,
  TikTokIncompleteChunkError,
  chunkPlan,
  chunkRange,
  classifyCode,
  classifyFailReason,
  fetchPostStatus,
  initInboxUpload,
  putChunk,
  receivedBytes,
  refreshTiktokTokens,
  tiktokAuthorizationUrl,
} from "@/lib/tiktok";

const MB = 1024 * 1024;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("TIKTOK_CLIENT_KEY", "tk");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "ts");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// TikTok'un parça kuralı (Media Transfer Guide): yanlış plan init'te 400 alır.
describe("chunkPlan", () => {
  it("5 MB'tan küçük dosya tek parça, parça = dosya", () => {
    expect(chunkPlan(4 * MB)).toEqual({ chunkSize: 4 * MB, totalChunks: 1 });
  });

  it("16 MB'tan küçük dosya tek parça", () => {
    expect(chunkPlan(10 * MB)).toEqual({ chunkSize: 10 * MB, totalChunks: 1 });
  });

  // 31354355: prod'da `invalid_params` ile reddedilen video (2026-12-23).
  it.each([TIKTOK_CHUNK, TIKTOK_CHUNK + 1, 31354355, 2 * TIKTOK_CHUNK - 1])(
    "16–32 MiB arası tek parça, parça = dosya (%i bayt)",
    (size) => {
      const plan = chunkPlan(size);
      expect(plan).toEqual({ chunkSize: size, totalChunks: 1 });
      expect(chunkRange(plan, 0, size)).toEqual({ start: 0, end: size - 1 });
    }
  );

  it("32 MiB'tan itibaren iki parça", () => {
    expect(chunkPlan(2 * TIKTOK_CHUNK)).toEqual({ chunkSize: TIKTOK_CHUNK, totalChunks: 2 });
  });

  it("adet ⌊boyut / parça⌋, artan baytlar son parçaya", () => {
    const size = 40 * MB + 123;
    const plan = chunkPlan(size);
    expect(plan).toEqual({ chunkSize: TIKTOK_CHUNK, totalChunks: 2 });
    expect(chunkRange(plan, 0, size)).toEqual({ start: 0, end: TIKTOK_CHUNK - 1 });
    expect(chunkRange(plan, 1, size)).toEqual({ start: TIKTOK_CHUNK, end: size - 1 });
  });

  it("hiçbir parça 5 MB'tan küçük ya da 64 MB'tan büyük değil (son parça ≤ 128 MB)", () => {
    for (const size of [5 * MB, 17 * MB, 33 * MB, 100 * MB, 999 * MB]) {
      const plan = chunkPlan(size);
      for (let i = 0; i < plan.totalChunks; i += 1) {
        const { start, end } = chunkRange(plan, i, size);
        const len = end - start + 1;
        expect(len).toBeGreaterThanOrEqual(Math.min(TIKTOK_MIN_CHUNK, size));
        expect(len).toBeLessThanOrEqual(i === plan.totalChunks - 1 ? 128 * MB : 64 * MB);
      }
    }
  });

  it("boş dosya kalıcı hata", () => {
    expect(() => chunkPlan(0)).toThrow(TikTokError);
  });
});

describe("hata sınıfları", () => {
  it.each([
    ["spam_risk_too_many_pending_share", 403, "quota"],
    ["spam_risk_user_banned_from_posting", 403, "quota"],
    ["access_token_invalid", 401, "auth"],
    ["scope_not_authorized", 401, "auth"],
    ["invalid_grant", 400, "auth"],
    ["rate_limit_exceeded", 429, "transient"],
    ["invalid_param", 400, "permanent"],
    [null, 503, "transient"],
  ] as const)("%s / HTTP %s → %s", (code, status, kind) => {
    expect(classifyCode(code, status, "x").kind).toBe(kind);
  });

  it.each([
    ["file_format_check_failed", "permanent"],
    ["duration_check_failed", "permanent"],
    ["spam_risk_text", "permanent"],
    ["spam_risk_too_many_posts", "quota"],
    ["auth_removed", "auth"],
    ["internal", "transient"],
  ] as const)("fail_reason %s → %s", (reason, kind) => {
    expect(classifyFailReason(reason).kind).toBe(kind);
  });

  it("hata metni yalnız durum ve kod taşır", () => {
    expect(classifyCode("access_token_invalid", 401, "TikTok durum sorgusu").message).toBe(
      "TikTok durum sorgusu: HTTP 401 (access_token_invalid)"
    );
  });
});

describe("OAuth", () => {
  it("onay adresi: virgülle ayrılmış iki kapsam, video.publish yok", () => {
    const url = new URL(tiktokAuthorizationUrl({ state: "s", redirectUri: "https://app.example/cb" }));
    expect(url.origin + url.pathname).toBe("https://www.tiktok.com/v2/auth/authorize/");
    expect(url.searchParams.get("scope")).toBe("user.info.basic,video.upload");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("s");
  });

  it("yenileme yeni refresh token'ı döner", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { access_token: "act.2", refresh_token: "rft.2", scope: "user.info.basic,video.upload" }));
    expect(await refreshTiktokTokens("rft.1")).toMatchObject({
      accessToken: "act.2",
      refreshToken: "rft.2",
      scopes: ["user.info.basic", "video.upload"],
    });
    expect(String(fetchMock.mock.calls[0][1].body)).toContain("grant_type=refresh_token");
  });

  it("200 içinde dönen invalid_grant auth hatasıdır", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { error: "invalid_grant", error_description: "x" }));
    await expect(refreshTiktokTokens("rft.1")).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("yükleme uçları", () => {
  it("init gövdesi FILE_UPLOAD planını taşır", async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { data: { publish_id: "p1", upload_url: "https://u.example/1" }, error: { code: "ok" } })
    );
    const out = await initInboxUpload({ accessToken: "a", size: 40 * MB, plan: chunkPlan(40 * MB) });
    expect(out).toEqual({ publishId: "p1", uploadUrl: "https://u.example/1" });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      source_info: { source: "FILE_UPLOAD", video_size: 40 * MB, chunk_size: TIKTOK_CHUNK, total_chunk_count: 2 },
    });
  });

  it("init 403 spam_risk_too_many_pending_share → quota", async () => {
    fetchMock.mockResolvedValueOnce(json(403, { error: { code: "spam_risk_too_many_pending_share" } }));
    await expect(initInboxUpload({ accessToken: "a", size: MB, plan: chunkPlan(MB) })).rejects.toMatchObject({
      kind: "quota",
    });
  });

  it("parça: 206 devam, 201 tamam, Content-Range doğru", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 206 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 201 }));
    const bytes = new Uint8Array(10);
    expect(await putChunk({ uploadUrl: "https://u", bytes, start: 0, size: 20, contentType: "video/mp4" })).toBe(false);
    expect(await putChunk({ uploadUrl: "https://u", bytes, start: 10, size: 20, contentType: "video/mp4" })).toBe(true);
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ "Content-Range": "bytes 10-19/20", "Content-Length": "10" });
  });

  // 2026-12-20/21: TikTok 16 MiB'lık ilk parçadan sonra bu başlığı döndü ve
  // #125 onu "eksik" saydı (prod hatası: "16777217/16777216 bayt"); 4 slotun
  // hepsi düştü. Başlıktaki N alınan bayt SAYISI. Örnek varsayımdan değil,
  // gerçek yanıttan: önceki test `bytes 0-9/20`yi tam sanıp hatayı onaylıyordu.
  it("parça: prod'daki gerçek yanıt (16 MiB sonrası bytes 0-16777216) tam alım sayılır", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 206, headers: { "Content-Range": "bytes 0-16777216/48000000" } })
    );
    const bytes = new Uint8Array(TIKTOK_CHUNK);
    expect(
      await putChunk({ uploadUrl: "https://u", bytes, start: 0, size: 48_000_000, contentType: "video/mp4" })
    ).toBe(false);
  });

  it("parça: Content-Range alınan bayt sayısını söylüyor, tamsa devam", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 206, headers: { "Content-Range": "bytes 0-10/20" } }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 201, headers: { "Content-Range": "bytes 0-20/20" } }));
    const bytes = new Uint8Array(10);
    expect(await putChunk({ uploadUrl: "https://u", bytes, start: 0, size: 20, contentType: "video/mp4" })).toBe(false);
    expect(await putChunk({ uploadUrl: "https://u", bytes, start: 10, size: 20, contentType: "video/mp4" })).toBe(true);
  });

  it("parça: TikTok gönderilenden azını aldığını söylüyorsa eksik-parça hatası", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 206, headers: { "Content-Range": "bytes 0-5/20" } }));
    const out = putChunk({ uploadUrl: "https://u", bytes: new Uint8Array(10), start: 0, size: 20, contentType: "video/mp4" });
    await expect(out).rejects.toBeInstanceOf(TikTokIncompleteChunkError);
    await expect(out).rejects.toThrow("5/10 bayt");
  });

  it("parça: sayım kümülatif, önceki parçada kalan boşluk sonrakinde yakalanır", async () => {
    // İkinci parça (10–19) gitti ama TikTok toplam 15 bayt diyor: ilkinden 5 bayt eksik.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 206, headers: { "Content-Range": "bytes 0-15/30" } }));
    await expect(
      putChunk({ uploadUrl: "https://u", bytes: new Uint8Array(10), start: 10, size: 30, contentType: "video/mp4" })
    ).rejects.toThrow("15/20 bayt");
  });

  it("parça: fazlası ya da tanınmayan başlık yüklemeyi durdurmaz", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 206, headers: { "Content-Range": "bytes 0-11/20" } }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 206, headers: { "Content-Range": "bytes */20" } }));
    const bytes = new Uint8Array(10);
    expect(await putChunk({ uploadUrl: "https://u", bytes, start: 0, size: 20, contentType: "video/mp4" })).toBe(false);
    expect(await putChunk({ uploadUrl: "https://u", bytes, start: 0, size: 20, contentType: "video/mp4" })).toBe(false);
  });

  // 201'de TikTok taslağı işlemeye başlamıştır: hata fırlatmak onu geri
  // almaz, yeniden deneme yalnızca kopya taslak açardı.
  it("parça: 201'in başlığına bakılmaz, eksik dese bile tamam sayılır", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 201, headers: { "Content-Range": "bytes 0-19/20" } }));
    expect(
      await putChunk({ uploadUrl: "https://u", bytes: new Uint8Array(10), start: 10, size: 20, contentType: "video/mp4" })
    ).toBe(true);
  });

  it.each([
    ["bytes 0-1234/5000", 1234],
    ["bytes 0-0/1", 0],
    [null, null],
    ["garip", null],
  ])("receivedBytes(%s) → %s", (header, expected) => {
    expect(receivedBytes(header)).toBe(expected);
  });

  it("parça 403 (upload_url süresi geçti) geçici", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(
      putChunk({ uploadUrl: "https://u", bytes: new Uint8Array(1), start: 0, size: 1, contentType: "video/mp4" })
    ).rejects.toMatchObject({ kind: "transient" });
  });

  it.each([
    ["SEND_TO_USER_INBOX", "delivered"],
    ["PUBLISH_COMPLETE", "delivered"],
    ["PROCESSING_UPLOAD", "processing"],
  ])("durum %s → %s", async (status, state) => {
    fetchMock.mockResolvedValueOnce(json(200, { data: { status, uploaded_bytes: 5 }, error: { code: "ok" } }));
    expect((await fetchPostStatus("a", "p1")).state).toBe(state);
  });

  it("FAILED durumunun nedeni sınıflandırılır", async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { data: { status: "FAILED", fail_reason: "duration_check_failed" }, error: { code: "ok" } })
    );
    const status = await fetchPostStatus("a", "p1");
    expect(status).toMatchObject({ state: "failed", error: { kind: "permanent" } });
  });
});
