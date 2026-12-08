import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@upstash/qstash", async () => (await import("@tests/helpers/qstash")).qstashModule());
vi.mock("@/lib/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email")>();
  return { ...actual, sendAgencyNoticeEmail: vi.fn(async () => ({ sent: true })) };
});
vi.mock("@/lib/push", () => ({
  notifyClientUsers: vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 })),
}));

import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { sendAgencyNoticeEmail } from "@/lib/email";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { markChannelRevoked, tiktokAccessToken } from "@/lib/channels";
import { notifyClientUsers } from "@/lib/push";
import { resetRateLimiter } from "@/lib/rate-limit";
import { createAgency, createClient, resetDb } from "@tests/helpers/db";
import { createClientUser, portalCookie, portalRequest } from "@tests/helpers/portal";
import { resetQstashMock } from "@tests/helpers/qstash";
import { POST as CONNECT } from "./[platform]/connect/route";
import { DELETE } from "./[platform]/route";
import { GET as CALLBACK } from "@/app/api/channels/[platform]/callback/route";

const ORIGIN = "https://app.example";
const p = (platform: string) => ({ params: Promise.resolve({ platform }) });

let clientId: string;
let cookie: string;
let fetchMock: ReturnType<typeof vi.fn>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(async () => {
  await resetDb();
  resetRateLimiter();
  resetQstashMock();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("APP_URL", ORIGIN);
  vi.stubEnv("YOUTUBE_CLIENT_ID", "cid");
  vi.stubEnv("YOUTUBE_CLIENT_SECRET", "csecret");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const agency = await createAgency();
  clientId = (await createClient(agency.id)).id;
  cookie = portalCookie(await createClientUser(clientId));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const connect = (platform = "youtube", opts: { cookie?: string; origin?: string } = {}) =>
  CONNECT(
    portalRequest(`/api/portal/channels/${platform}/connect`, {
      method: "POST",
      cookie: opts.cookie ?? cookie,
      origin: opts.origin ?? "http://localhost",
    }),
    p(platform)
  );

async function stateFromConnect(): Promise<string> {
  const res = await connect();
  const { url } = await res.json();
  return new URL(url).searchParams.get("state")!;
}

const callback = (query: string, withCookie?: string) =>
  CALLBACK(
    new Request(`http://localhost/api/channels/youtube/callback?${query}`, {
      headers: withCookie ? { cookie: withCookie } : {},
    }),
    p("youtube")
  );

function googleOk() {
  fetchMock
    .mockResolvedValueOnce(json(200, { access_token: "ya29.a", refresh_token: "1//r-SECRET" }))
    .mockResolvedValueOnce(json(200, { items: [{ id: "UC123", snippet: { title: "Furkan Teacher" } }] }));
}

describe("POST /api/portal/channels/[platform]/connect", () => {
  it("oturumsuz 401, yabancı origin 403", async () => {
    expect((await connect("youtube", { cookie: "" })).status).toBe(401);
    expect((await connect("youtube", { origin: "https://evil.example" })).status).toBe(403);
  });

  it("bilinmeyen platform 400; sağlayıcı env'i yoksa 503", async () => {
    expect((await connect("instagram")).status).toBe(400);
    expect((await connect("tiktok")).status).toBe(503);
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "");
    expect((await connect("youtube")).status).toBe(503);
  });

  it("Google adresini döner; state hash'iyle, verifier şifreli saklanır", async () => {
    const res = await connect();
    expect(res.status).toBe(200);
    const url = new URL((await res.json()).url);
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/channels/youtube/callback`);
    const state = url.searchParams.get("state")!;
    const row = await db.oAuthState.findFirstOrThrow({ where: { clientId } });
    expect(row.stateHash).toBe(createHash("sha256").update(state).digest("hex"));
    expect(row.codeVerifier.startsWith("enc:v1:")).toBe(true);
  });
});

describe("GET /api/channels/youtube/callback", () => {
  it("başarılı bağlama: token şifreli yazılır, ajansa haber gider, Ayarlar'a döner", async () => {
    const state = await stateFromConnect();
    googleOk();
    const res = await callback(`state=${state}&code=abc`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/portal/ayarlar?kanal=youtube&durum=bagli`);
    const channel = await db.clientChannel.findUniqueOrThrow({
      where: { clientId_platform: { clientId, platform: "youtube" } },
    });
    expect(channel).toMatchObject({ status: "connected", displayName: "Furkan Teacher", externalAccountId: "UC123" });
    expect(channel.refreshToken!.startsWith("enc:v1:")).toBe(true);
    expect(channel.refreshToken).not.toContain("SECRET");
    expect(vi.mocked(sendAgencyNoticeEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ event: "platform_notice" })
    );
    // Token değişimi PKCE verifier'ı taşıyor.
    expect(String(fetchMock.mock.calls[0][1].body)).toContain("code_verifier=");
  });

  it("aynı state ikinci kez kullanılamaz", async () => {
    const state = await stateFromConnect();
    googleOk();
    await callback(`state=${state}&code=abc`);
    const again = await callback(`state=${state}&code=abc`);
    expect(again.headers.get("location")).toContain("durum=gecersiz");
  });

  it("süresi geçmiş ya da bilinmeyen state reddedilir", async () => {
    const state = await stateFromConnect();
    await db.oAuthState.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await callback(`state=${state}&code=abc`)).headers.get("location")).toContain("durum=gecersiz");
    expect((await callback(`state=uydurma&code=abc`)).headers.get("location")).toContain("durum=gecersiz");
    expect(await db.clientChannel.count()).toBe(0);
  });

  it("dönüşte başka müşterinin oturumu varsa bağlamaz", async () => {
    const state = await stateFromConnect();
    const otherAgency = await createAgency();
    const other = await createClient(otherAgency.id);
    const otherCookie = portalCookie(await createClientUser(other.id));
    const res = await callback(`state=${state}&code=abc`, otherCookie);
    expect(res.headers.get("location")).toContain("durum=hesap");
    expect(await db.clientChannel.count()).toBe(0);
  });

  it("kullanıcı Google'da vazgeçti: iptal, state yine tüketildi", async () => {
    const state = await stateFromConnect();
    expect((await callback(`state=${state}&error=access_denied`)).headers.get("location")).toContain("durum=iptal");
    expect(await db.oAuthState.count()).toBe(0);
  });

  it("Google refresh token vermezse bağlantı yazılmaz", async () => {
    const state = await stateFromConnect();
    fetchMock.mockResolvedValueOnce(json(200, { access_token: "ya29.a" }));
    expect((await callback(`state=${state}&code=abc`)).headers.get("location")).toContain("durum=hata");
    expect(await db.clientChannel.count()).toBe(0);
  });
});

describe("DELETE /api/portal/channels/[platform]", () => {
  const del = (platform = "youtube") =>
    DELETE(
      portalRequest(`/api/portal/channels/${platform}`, { method: "DELETE", cookie, origin: "http://localhost" }),
      p(platform)
    );

  it("bağlı hesap yoksa 404", async () => {
    expect((await del()).status).toBe(404);
  });

  it("keser: token silinir, Google'da izin düşürülür", async () => {
    const state = await stateFromConnect();
    googleOk();
    await callback(`state=${state}&code=abc`);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    expect((await del()).status).toBe(200);
    const channel = await db.clientChannel.findFirstOrThrow({ where: { clientId } });
    expect(channel).toMatchObject({ status: "revoked", refreshToken: null });
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("oauth2.googleapis.com/revoke");
  });

  it("başka müşterinin bağlantısına dokunmaz", async () => {
    const otherAgency = await createAgency();
    const other = await createClient(otherAgency.id);
    await db.clientChannel.create({ data: { clientId: other.id, platform: "youtube", refreshToken: "enc:v1:x" } });
    expect((await del()).status).toBe(404);
    expect((await db.clientChannel.findFirstOrThrow({ where: { clientId: other.id } })).status).toBe("connected");
  });
});

describe("markChannelRevoked", () => {
  it("geçişte bir kez bildirir; ikinci çağrı sessiz", async () => {
    await db.clientChannel.create({ data: { clientId, platform: "youtube", refreshToken: "enc:v1:x" } });
    expect(await markChannelRevoked(clientId, "youtube")).toBe(true);
    expect(await markChannelRevoked(clientId, "youtube")).toBe(false);
    expect(vi.mocked(notifyClientUsers)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendAgencyNoticeEmail)).toHaveBeenCalledTimes(1);
  });
});

// ─── V13d — TikTok ─────────────────────────────────────────────────────────

describe("TikTok bağlama", () => {
  beforeEach(() => {
    vi.stubEnv("TIKTOK_CLIENT_KEY", "tk-key");
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "tk-secret");
  });

  const tiktokCallback = (query: string) =>
    CALLBACK(new Request(`http://localhost/api/channels/tiktok/callback?${query}`), p("tiktok"));

  async function tiktokState(): Promise<string> {
    const res = await connect("tiktok");
    expect(res.status).toBe(200);
    return new URL((await res.json()).url).searchParams.get("state")!;
  }

  function tiktokOk(scope = "user.info.basic,video.upload") {
    fetchMock
      .mockResolvedValueOnce(
        json(200, { access_token: "act.a", refresh_token: "rft.r-SECRET", open_id: "oid-1", scope })
      )
      .mockResolvedValueOnce(json(200, { data: { user: { open_id: "oid-1", display_name: "furkanteacher" } } }));
  }

  it("TikTok onay adresi: iki kapsam, onay ekranı her seferinde, PKCE yok", async () => {
    const res = await connect("tiktok");
    const url = new URL((await res.json()).url);
    expect(url.host).toBe("www.tiktok.com");
    expect(url.searchParams.get("client_key")).toBe("tk-key");
    expect(url.searchParams.get("scope")).toBe("user.info.basic,video.upload");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/channels/tiktok/callback`);
    expect(url.searchParams.get("disable_auto_auth")).toBe("1");
    expect(url.searchParams.has("code_challenge")).toBe(false);
  });

  it("başarılı bağlama: refresh token şifreli, görünen ad ve open_id yazılır", async () => {
    const state = await tiktokState();
    tiktokOk();
    const res = await tiktokCallback(`state=${state}&code=abc&scopes=user.info.basic,video.upload`);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/portal/ayarlar?kanal=tiktok&durum=bagli`);
    const channel = await db.clientChannel.findUniqueOrThrow({
      where: { clientId_platform: { clientId, platform: "tiktok" } },
    });
    expect(channel).toMatchObject({ status: "connected", displayName: "furkanteacher", externalAccountId: "oid-1" });
    expect(channel.refreshToken).not.toContain("SECRET");
    expect(decryptSecret(channel.refreshToken!)).toBe("rft.r-SECRET");
    const tokenBody = String(fetchMock.mock.calls[0][1].body);
    expect(tokenBody).toContain("grant_type=authorization_code");
    expect(tokenBody).toContain("client_key=tk-key");
  });

  it("video.upload izni kapatılmışsa bağlamaz, izni geri alır ve 'izin' der", async () => {
    const state = await tiktokState();
    fetchMock
      .mockResolvedValueOnce(json(200, { access_token: "act.a", refresh_token: "rft.r", scope: "user.info.basic" }))
      .mockResolvedValueOnce(json(200, {}));
    const res = await tiktokCallback(`state=${state}&code=abc`);
    expect(res.headers.get("location")).toContain("kanal=tiktok&durum=izin");
    expect(await db.clientChannel.count()).toBe(0);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/v2/oauth/revoke/");
  });

  it("TikTok ekranında vazgeçildi: iptal", async () => {
    const state = await tiktokState();
    const res = await tiktokCallback(`state=${state}&error=access_denied`);
    expect(res.headers.get("location")).toContain("kanal=tiktok&durum=iptal");
  });

  it("token değişimi 200 içinde hata dönerse bağlantı yazılmaz", async () => {
    const state = await tiktokState();
    fetchMock.mockResolvedValueOnce(json(200, { error: "invalid_request", error_description: "x" }));
    expect((await tiktokCallback(`state=${state}&code=abc`)).headers.get("location")).toContain("durum=hata");
    expect(await db.clientChannel.count()).toBe(0);
  });

  it("keserken önce erişim token'ı alır, sonra TikTok'ta iptal eder", async () => {
    await db.clientChannel.create({
      data: { clientId, platform: "tiktok", refreshToken: encryptSecret("rft.1") },
    });
    fetchMock
      .mockResolvedValueOnce(json(200, { access_token: "act.x", refresh_token: "rft.2" }))
      .mockResolvedValueOnce(json(200, {}));
    const res = await DELETE(
      portalRequest(`/api/portal/channels/tiktok`, { method: "DELETE", cookie, origin: "http://localhost" }),
      p("tiktok")
    );
    expect(res.status).toBe(200);
    expect(await db.clientChannel.findFirstOrThrow({ where: { clientId } })).toMatchObject({
      status: "revoked",
      refreshToken: null,
    });
    const revoke = fetchMock.mock.calls[1];
    expect(String(revoke[0])).toContain("/v2/oauth/revoke/");
    expect(String(revoke[1].body)).toContain("token=act.x");
  });
});

describe("tiktokAccessToken — dönen refresh token", () => {
  beforeEach(() => {
    vi.stubEnv("TIKTOK_CLIENT_KEY", "tk-key");
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "tk-secret");
  });

  /** TikTok gibi davranır: her geçerli token bir sonrakini verir, kullanılan ölür. */
  function rotatingTiktok() {
    const alive = new Set(["rft.1"]);
    let seq = 1;
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const token = new URLSearchParams(String(init.body)).get("refresh_token")!;
      if (!alive.delete(token)) return json(400, { error: "invalid_grant" });
      seq += 1;
      alive.add(`rft.${seq}`);
      return json(200, { access_token: `act.${seq}`, refresh_token: `rft.${seq}` });
    });
  }

  it("yeni refresh token her yenilemede yazılır", async () => {
    await db.clientChannel.create({ data: { clientId, platform: "tiktok", refreshToken: encryptSecret("rft.1") } });
    rotatingTiktok();
    expect(await tiktokAccessToken(clientId)).toEqual({ ok: true, accessToken: "act.2" });
    expect(await tiktokAccessToken(clientId)).toEqual({ ok: true, accessToken: "act.3" });
    const channel = await db.clientChannel.findFirstOrThrow({ where: { clientId } });
    expect(decryptSecret(channel.refreshToken!)).toBe("rft.3");
  });

  // Kilit olmasaydı ikisi de rft.1'i okur, ikincisi invalid_grant alıp
  // sağlam kanalı "kopuk" işaretlerdi.
  it("eşzamanlı iki yenileme sıraya girer; kanal kopmaz", async () => {
    await db.clientChannel.create({ data: { clientId, platform: "tiktok", refreshToken: encryptSecret("rft.1") } });
    rotatingTiktok();
    const [a, b] = await Promise.all([tiktokAccessToken(clientId), tiktokAccessToken(clientId)]);
    expect(a.ok && b.ok).toBe(true);
    const channel = await db.clientChannel.findFirstOrThrow({ where: { clientId } });
    expect(channel.status).toBe("connected");
    expect(decryptSecret(channel.refreshToken!)).toBe("rft.3");
    expect(vi.mocked(notifyClientUsers)).not.toHaveBeenCalled();
  });

  it("invalid_grant: kanal kopuk işaretlenir, bildirim bir kez", async () => {
    await db.clientChannel.create({ data: { clientId, platform: "tiktok", refreshToken: encryptSecret("rft.olu") } });
    rotatingTiktok();
    expect(await tiktokAccessToken(clientId)).toEqual({ ok: false, reason: "revoked" });
    expect((await db.clientChannel.findFirstOrThrow({ where: { clientId } })).status).toBe("revoked");
    expect(vi.mocked(notifyClientUsers)).toHaveBeenCalledTimes(1);
  });

  it("bağlı değilse TikTok'a gitmez", async () => {
    expect(await tiktokAccessToken(clientId)).toEqual({ ok: false, reason: "not_connected" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
