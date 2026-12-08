import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  YouTubeError,
  authorizationUrl,
  classifyResponse,
  createPkce,
  exchangeCode,
  nextByteFromRange,
  queryUpload,
  refreshAccessToken,
  startUpload,
  uploadChunk,
  videoDescription,
  videoTags,
  videoTitle,
} from "@/lib/youtube";

// Ağ yok: `fetch` her testte sahte. Sır sızıntısı kontrolü için token'lar ayırt edici.
const REFRESH = "1//refresh-SECRET-abc";
const ACCESS = "ya29.access-SECRET-xyz";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("YOUTUBE_CLIENT_ID", "cid.apps.googleusercontent.com");
  vi.stubEnv("YOUTUBE_CLIENT_SECRET", "csecret");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("hata sınıflandırma", () => {
  const cases: [number, unknown, string][] = [
    [400, { error: "invalid_grant" }, "auth"],
    [401, { error: { errors: [{ reason: "authError" }] } }, "auth"],
    [403, { error: { errors: [{ reason: "quotaExceeded" }] } }, "quota"],
    [403, { error: { errors: [{ reason: "uploadLimitExceeded" }] } }, "permanent"],
    [400, { error: { errors: [{ reason: "invalidTitle" }] } }, "permanent"],
    [404, {}, "session"],
    [410, {}, "session"],
    [429, {}, "transient"],
    [503, {}, "transient"],
  ];
  it.each(cases)("HTTP %i %j → %s", async (status, body, kind) => {
    expect((await classifyResponse(json(status, body), "x")).kind).toBe(kind);
  });

  it("metin yalnızca durum ve kodu taşır", async () => {
    const err = await classifyResponse(
      json(403, { error: { errors: [{ reason: "quotaExceeded", message: `token ${ACCESS}` }] } }),
      "YouTube yükleme oturumu"
    );
    expect(err.message).toBe("YouTube yükleme oturumu: HTTP 403 (quotaExceeded)");
  });
});

describe("OAuth", () => {
  it("yetki adresi PKCE, offline erişim ve state taşır", () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    const url = new URL(authorizationUrl({ state: "st", challenge, redirectUri: "https://app/cb" }));
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("scope")).toContain("youtube.upload");
  });

  it("kod değişimi refresh token'sız dönerse bağlantı kaydedilmez", async () => {
    fetchMock.mockResolvedValue(json(200, { access_token: ACCESS }));
    await expect(exchangeCode({ code: "c", verifier: "v", redirectUri: "r" })).rejects.toMatchObject({ kind: "auth" });
  });

  it("invalid_grant → auth, mesajda token yok", async () => {
    fetchMock.mockResolvedValue(json(400, { error: "invalid_grant", error_description: `bad ${REFRESH}` }));
    const err = (await refreshAccessToken(REFRESH).catch((e) => e)) as YouTubeError;
    expect(err.kind).toBe("auth");
    expect(err.message).not.toContain("SECRET");
  });

  it("ağ hatası geçici sayılır ve ayrıntı taşımaz", async () => {
    fetchMock.mockRejectedValue(new Error(`connect ECONNREFUSED ${REFRESH}`));
    const err = (await refreshAccessToken(REFRESH).catch((e) => e)) as YouTubeError;
    expect(err).toMatchObject({ kind: "transient", message: "Google token yenileme: ağ hatası" });
  });

  it("env yoksa config hatası", async () => {
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "");
    await expect(refreshAccessToken(REFRESH)).rejects.toMatchObject({ kind: "config" });
  });
});

describe("video bilgileri", () => {
  it("üretilmiş başlık önce; yoksa hashtag olmayan ilk satır", () => {
    expect(videoTitle("Make mi do mu?", "x")).toBe("Make mi do mu?");
    expect(videoTitle(null, "\n#ingilizce\n  Since mi for mu?  \nikinci")).toBe("Since mi for mu?");
    expect(videoTitle("  ", "#a #b")).toBe("Video");
  });

  it("başlık ≤ 100, < ve > ayıklanır", () => {
    expect(videoTitle("a<b>c", "")).toBe("abc");
    const long = videoTitle("x".repeat(150), "");
    expect(long).toHaveLength(100);
    expect(long.endsWith("…")).toBe(true);
  });

  // 2026-12-08'de canlıda kesik çıkan iki başlığın caption'ları (ilk satırlar).
  it("uzun ilk satır cümle sonunda kısaltılır; alıntıdaki nokta cümle sonu sayılmaz", () => {
    const caption =
      '"Sana imreniyorum." cümlesini İngilizce\'ye çeviriyoruz. Önce kim imreniyor diye soruyoruz: Benim, yani I. Sonra imrenmek fiilini buluyoruz: admire.\n\n#ingilizce';
    expect(videoTitle(null, caption)).toBe('"Sana imreniyorum." cümlesini İngilizce\'ye çeviriyoruz.');
  });

  it("cümle sınırı yoksa yan cümle sınırında, işaret ve … olmadan", () => {
    const caption =
      'İngilizce konuşabilir misin lütfen?" cümlesini İngilizceye nasıl çeviririz, beraber adım adım kuralım.';
    expect(videoTitle(null, caption)).toBe(
      'İngilizce konuşabilir misin lütfen?" cümlesini İngilizceye nasıl çeviririz',
    );
  });

  it("hiç sınır yoksa kelime ortasından değil son boşluktan keser", () => {
    const title = videoTitle(null, `${"kelime ".repeat(20)}son`);
    expect(title.length).toBeLessThanOrEqual(100);
    expect(title).toMatch(/kelime…$/);
  });

  it("20 karakterden kısa ilk cümle başlık olmaz", () => {
    const caption = `Merhaba! ${"uzun ama noktasız bir anlatım ".repeat(5)}`;
    const title = videoTitle(null, caption);
    expect(title).not.toBe("Merhaba!");
    expect(title.endsWith("…")).toBe(true);
  });

  it("100 karaktere sığan satır olduğu gibi kalır", () => {
    const line = '"Beni seviyor musun?" cümlesini İngilizceye nasıl çevireceğini merak ettin mi?';
    expect(videoTitle(null, line)).toBe(line);
  });

  it("açıklama bayt sınırında kesilir, yarım karakter bırakmaz", () => {
    const desc = videoDescription("ğ".repeat(4000));
    expect(new TextEncoder().encode(desc).length).toBeLessThanOrEqual(4900);
    expect(desc).not.toContain("�");
  });
});

describe("resumable yükleme", () => {
  it("oturum adresi Location başlığından", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200, headers: { location: "https://up/1" } }));
    const uri = await startUpload({ accessToken: ACCESS, size: 10, contentType: "video/mp4", title: "t", description: "d" });
    expect(uri).toBe("https://up/1");
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers["X-Upload-Content-Length"]).toBe("10");
    const body = JSON.parse(init.body);
    expect(body.status).toEqual({
      privacyStatus: "public",
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: false,
      embeddable: true,
      publicStatsViewable: true,
      license: "youtube",
    });
    // Kategori "Eğitim", dil Türkçe; etiket verilmezse alan hiç gönderilmez.
    expect(body.snippet).toEqual({
      title: "t",
      description: "d",
      categoryId: "27",
      defaultLanguage: "tr",
      defaultAudioLanguage: "tr",
    });
  });

  it("etiketler gövdeye gider", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200, headers: { location: "https://up/1" } }));
    await startUpload({ accessToken: ACCESS, size: 10, contentType: "video/mp4", title: "t", description: "d", tags: ["ingilizce"] });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).snippet.tags).toEqual(["ingilizce"]);
  });

  it("videoTags: hashtag'lerden, tekrarsız, Türkçe harfli, 500 karakter sınırının altında", () => {
    expect(videoTags("Make mi do mu?\n#ingilizce #İngilizceÖğreniyorum #ingilizce #shorts")).toEqual([
      "ingilizce",
      "İngilizceÖğreniyorum",
      "shorts",
    ]);
    expect(videoTags("Hashtag yok")).toEqual([]);
    const many = Array.from({ length: 60 }, (_, i) => `#etiket${i}abcdef`).join(" ");
    const tags = videoTags(many);
    expect(tags.reduce((sum, tag) => sum + tag.length + 2, 0)).toBeLessThanOrEqual(480);
    expect(tags.length).toBeGreaterThan(10);
  });

  it("Range başlığından sıradaki bayt", () => {
    expect(nextByteFromRange("bytes=0-8388607")).toBe(8388608);
    expect(nextByteFromRange(null)).toBe(0);
  });

  it("durum sorgusu: 308 → devam, 200 → bitti", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 308, headers: { range: "bytes=0-99" } }));
    expect(await queryUpload("https://up/1", ACCESS, 500)).toEqual({ done: false, nextByte: 100 });
    fetchMock.mockResolvedValueOnce(json(200, { id: "vid1" }));
    expect(await queryUpload("https://up/1", ACCESS, 500)).toEqual({ done: true, videoId: "vid1" });
    expect(fetchMock.mock.calls[0][1].headers["Content-Range"]).toBe("bytes */500");
  });

  it("parça Content-Range'i doğru; oturum düşmüşse session", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 308, headers: { range: "bytes=0-3" } }));
    const out = await uploadChunk({ uploadUri: "https://up/1", accessToken: ACCESS, start: 0, bytes: new Uint8Array(4), size: 10 });
    expect(out).toEqual({ done: false, nextByte: 4 });
    expect(fetchMock.mock.calls[0][1].headers["Content-Range"]).toBe("bytes 0-3/10");
    fetchMock.mockResolvedValueOnce(json(404, {}));
    await expect(
      uploadChunk({ uploadUri: "https://up/1", accessToken: ACCESS, start: 4, bytes: new Uint8Array(6), size: 10 })
    ).rejects.toMatchObject({ kind: "session" });
  });
});
