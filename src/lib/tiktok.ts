/**
 * V13d (K37) — TikTok Login Kit + Content Posting API istemcisi. SDK yok,
 * `fetch` (YouTube'daki gerekçeyle aynı: tek ihtiyaç OAuth ve bir yükleme).
 *
 * Neden TASLAK (inbox) modu: denetimden geçmemiş uygulamanın doğrudan
 * yayını yalnız gizli hesaba ve `SELF_ONLY`; denetimden sonra da her paylaşımda
 * gizlilik seçimi + rıza ekranı zorunlu — slot saatindeki otomatik yayınla
 * çelişiyor. Taslak müşterinin TikTok gelen kutusuna düşer, o yayınlar.
 * Bedeli: `inbox/video/init` açıklama metni ALMIYOR; müşteri onu portaldan
 * kopyalayıp TikTok'a yapıştırıyor (bildirim + kopyala düğmesi).
 *
 * Dokümandan (2026-12-08) çıkan ve kodu biçimlendiren sınırlar:
 *   • access token 2 saat, refresh token İLK verilişten itibaren 180 gün ve
 *     HER yenilemede değişir — eskisi anında ölür. Yenileme kilitli olmalı
 *     (`channels.ts > withTiktokAccess`), yoksa iki eşzamanlı yenilemeden
 *     biri kanalı koparır.
 *   • 24 saatte en fazla 5 bekleyen taslak (`spam_risk_too_many_pending_share`).
 *   • `FILE_UPLOAD`: parça 5–64 MB, son parça ≤ 128 MB, sıralı `PUT`;
 *     `upload_url` 1 saat geçerli.
 *
 * Sır disiplini (CLAUDE.md): hata metinleri token, kod ya da `upload_url`
 * TAŞIMAZ — yalnızca HTTP durumu ve TikTok'un hata KODU (mesaj metni değil).
 *
 * Env: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`. Boşsa TikTok
 * yapılandırılmamış sayılır: kart "yakında" der, tick TikTok slotu üretmez.
 */

const AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const API = "https://open.tiktokapis.com";
const TOKEN_URL = `${API}/v2/oauth/token/`;
const REVOKE_URL = `${API}/v2/oauth/revoke/`;
const USER_URL = `${API}/v2/user/info/?fields=open_id,display_name`;
const INIT_URL = `${API}/v2/post/publish/inbox/video/init/`;
const STATUS_URL = `${API}/v2/post/publish/status/fetch/`;

/**
 * İkisi de zorunlu. `user.info.basic` yalnız görünen ad için; `video.upload`
 * taslak için. `video.publish` BİLEREK yok — gizlilik sayfası ve kullanım
 * şartları yalnız bu ikisini taahhüt ediyor (gizlilik testi bunu sayıyor).
 */
export const TIKTOK_SCOPES = ["user.info.basic", "video.upload"] as const;

/**
 * 24 saatte en fazla bu kadar bekleyen taslak. Portal TikTok saat sayısını
 * bununla sınırlar. Tick önceden SAYMAZ (müşteri paylaştıkça sınır açılır,
 * gönderim sayımı bunu görmez); dolduğunu TikTok'un `spam_risk_*` cevabı
 * söyler ve işçi slotu video harcamadan boş geçer.
 */
export const TIKTOK_PENDING_SHARE_LIMIT = 5;

export function tiktokConfigured(): boolean {
  return Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET);
}

function credentials(): { clientKey: string; clientSecret: string } {
  const clientKey = process.env.TIKTOK_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
  if (!clientKey || !clientSecret) throw new TikTokError("config", "TikTok yapılandırılmamış");
  return { clientKey, clientSecret };
}

// ─── Hatalar ───────────────────────────────────────────────────────────────

/**
 * Hata sınıfı, çağıranın NE yapacağını söyler (YouTube'un sınıflarıyla aynı
 * anlam, işçi ikisini aynı dallardan geçirir):
 *   • `auth`      — izin geri alınmış / token ölmüş: kanal kopar, video harcanmaz.
 *   • `quota`     — 5 taslak sınırı ya da hesap kısıtı: slot boş, video harcanmaz.
 *   • `permanent` — bu video TikTok'a gitmeyecek (format, süre…).
 *   • `transient` — ağ/5xx/429/`internal`: yeniden denenir.
 *   • `config`    — env eksik.
 */
export type TikTokErrorKind = "auth" | "quota" | "permanent" | "transient" | "config";

export class TikTokError extends Error {
  constructor(
    readonly kind: TikTokErrorKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "TikTokError";
  }
}

/**
 * Parçanın baytları eksik gitti (R2 kısa okudu ya da TikTok bir ara parçadan
 * sonra `Content-Range`'te daha azını aldığını söyledi). Geçici sayılır ama
 * gönderim KURTARILMAZ: TikTok sıradaki parçayı boşluğa bakmadan ekliyor ve
 * taslak boşluğa kadar oynayıp kesiliyor (2026-12-20: 16,4 sn'lik video 4,6 sn
 * düştü). İkisi de dosya tamamlanmadan (201'den önce) fark edilir, yani yarım
 * gönderim taslağa dönüşmez; çağıran publish_id'yi unutur ve yeniden deneme
 * temiz bir gönderim açar.
 */
export class TikTokIncompleteChunkError extends TikTokError {
  constructor(message: string, status?: number) {
    super("transient", message, status);
    this.name = "TikTokIncompleteChunkError";
  }
}

/**
 * Hesap ya da uygulama düzeyindeki ret: bu VİDEOYA özgü değil, sıradaki de
 * aynı cevabı alır. Videoyu kalıcı kaybetmek yerine slot boş geçer.
 */
const QUOTA_CODES = new Set([
  "spam_risk_too_many_pending_share",
  "spam_risk_too_many_posts",
  "spam_risk_user_banned_from_posting",
  "reached_active_user_cap",
]);
const AUTH_CODES = new Set(["access_token_invalid", "scope_not_authorized", "invalid_grant", "auth_removed"]);

/** API ve OAuth uçları iki ayrı gövde biçimi kullanıyor; yalnızca KOD alınır. */
async function errorCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: string | { code?: string } };
    if (typeof body.error === "string") return body.error;
    return body.error?.code && body.error.code !== "ok" ? body.error.code : null;
  } catch {
    return null;
  }
}

export function classifyCode(code: string | null, status: number | undefined, what: string): TikTokError {
  const detail = `${what}: ${status ? `HTTP ${status}` : "yanıt"}${code ? ` (${code})` : ""}`;
  if (code && AUTH_CODES.has(code)) return new TikTokError("auth", detail, status);
  if (code && QUOTA_CODES.has(code)) return new TikTokError("quota", detail, status);
  if (status === 401) return new TikTokError("auth", detail, status);
  if (code === "rate_limit_exceeded" || code === "internal" || code === "internal_error") {
    return new TikTokError("transient", detail, status);
  }
  if (status === 429 || (status !== undefined && status >= 500)) return new TikTokError("transient", detail, status);
  if (status === 400 || status === 403) return new TikTokError("permanent", detail, status);
  return new TikTokError("transient", detail, status);
}

async function classifyResponse(res: Response, what: string): Promise<TikTokError> {
  return classifyCode(await errorCode(res), res.status, what);
}

async function call(input: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new TikTokError("transient", `${what}: ağ hatası`);
  }
}

// ─── OAuth ─────────────────────────────────────────────────────────────────

/**
 * Web Login Kit PKCE kullanmıyor (yalnızca masaüstü); CSRF koruması `state`
 * (`channels.ts`: tek kullanımlık, hash'i saklanan, 10 dk).
 * `disable_auto_auth=1`: oturumu açık kullanıcıya da onay ekranı gösterilsin —
 * müşteri hangi hesabı bağladığını görmeden bağlanmasın.
 */
export function tiktokAuthorizationUrl(input: { state: string; redirectUri: string }): string {
  const { clientKey } = credentials();
  const params = new URLSearchParams({
    client_key: clientKey,
    response_type: "code",
    scope: TIKTOK_SCOPES.join(","),
    redirect_uri: input.redirectUri,
    state: input.state,
    disable_auto_auth: "1",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export type TikTokTokens = {
  accessToken: string;
  refreshToken: string;
  openId: string | null;
  scopes: string[];
};

function parseTokens(body: {
  access_token?: string;
  refresh_token?: string;
  open_id?: string;
  scope?: string;
}): TikTokTokens | null {
  if (!body.access_token || !body.refresh_token) return null;
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    openId: body.open_id ?? null,
    scopes: (body.scope ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}

async function tokenRequest(params: Record<string, string>, what: string): Promise<TikTokTokens> {
  const { clientKey, clientSecret } = credentials();
  const res = await call(
    TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_key: clientKey, client_secret: clientSecret, ...params }),
    },
    what
  );
  // OAuth ucu hatayı 200 ile de dönebiliyor (`{ error: "invalid_grant" }`).
  const body = (await res.json().catch(() => ({}))) as Record<string, string>;
  if (!res.ok || body.error) {
    throw classifyCode(typeof body.error === "string" ? body.error : null, res.status, what);
  }
  const tokens = parseTokens(body);
  if (!tokens) throw new TikTokError("auth", `${what}: token dönmedi`);
  return tokens;
}

export function exchangeTiktokCode(input: { code: string; redirectUri: string }): Promise<TikTokTokens> {
  return tokenRequest(
    { code: input.code, grant_type: "authorization_code", redirect_uri: input.redirectUri },
    "TikTok token değişimi"
  );
}

/** Dönen `refreshToken` YENİSİ; eskisi artık geçersiz — çağıran hemen yazmalı. */
export function refreshTiktokTokens(refreshToken: string): Promise<TikTokTokens> {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, "TikTok token yenileme");
}

/** Best-effort: bağlantı kesilirken uygulamanın TikTok'taki iznini düşürür. Throw etmez. */
export async function revokeTiktokToken(accessToken: string): Promise<boolean> {
  try {
    const { clientKey, clientSecret } = credentials();
    const res = await fetch(REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_key: clientKey, client_secret: clientSecret, token: accessToken }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchTiktokUser(accessToken: string): Promise<{ openId: string | null; displayName: string | null }> {
  const res = await call(USER_URL, { headers: { Authorization: `Bearer ${accessToken}` } }, "TikTok hesap bilgisi");
  if (!res.ok) throw await classifyResponse(res, "TikTok hesap bilgisi");
  const body = (await res.json()) as { data?: { user?: { open_id?: string; display_name?: string } } };
  return { openId: body.data?.user?.open_id ?? null, displayName: body.data?.user?.display_name ?? null };
}

// ─── Yükleme ───────────────────────────────────────────────────────────────

const MiB = 1024 * 1024;
export const TIKTOK_MIN_CHUNK = 5 * MiB;
export const TIKTOK_MAX_CHUNK = 64 * MiB;
/** Bizim seçtiğimiz parça: bir istekte bellekte tutulan bayt ile istek sayısı dengesi. */
export const TIKTOK_CHUNK = 16 * MiB;

export type ChunkPlan = { chunkSize: number; totalChunks: number };

/**
 * TikTok'un parça kuralı: 5 MB'tan küçük dosya tek parça (chunk = boyut);
 * değilse parça 5–64 MB, adet = ⌊boyut / parça⌋ ve artan baytlar SON parçaya
 * eklenir (son parça ≤ 128 MB — parça ≤ 64 MB iken kendiliğinden sağlanır).
 *
 * Tek parça çıkan dosyada parça = dosya boyutu. 16–32 MiB arasında taban
 * bölme 1 verir ve plan "1 parça, 16 MiB" derdi, oysa o parça dosyanın tamamını
 * taşıyor. Belge bunu açıkça yasaklamıyor ama prod'da bu planla giden tek
 * ölçülebilir video (29,9 MiB, 2026-12-23) `invalid_params` ile kalıcı
 * reddedildi; çok parçalı 33 videonun hepsi geçti.
 */
export function chunkPlan(size: number): ChunkPlan {
  if (size <= 0) throw new TikTokError("permanent", "Video boş");
  if (size < TIKTOK_MIN_CHUNK) return { chunkSize: size, totalChunks: 1 };
  const totalChunks = Math.floor(size / TIKTOK_CHUNK);
  if (totalChunks <= 1) return { chunkSize: size, totalChunks: 1 };
  return { chunkSize: TIKTOK_CHUNK, totalChunks };
}

/** `index`. parçanın `[start, end]` bayt aralığı (son parça kalan her şeyi alır). */
export function chunkRange(plan: ChunkPlan, index: number, size: number): { start: number; end: number } {
  const start = index * plan.chunkSize;
  const end = index === plan.totalChunks - 1 ? size - 1 : start + plan.chunkSize - 1;
  return { start, end };
}

export async function initInboxUpload(input: {
  accessToken: string;
  size: number;
  plan: ChunkPlan;
}): Promise<{ publishId: string; uploadUrl: string }> {
  const res = await call(
    INIT_URL,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${input.accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({
        source_info: {
          source: "FILE_UPLOAD",
          video_size: input.size,
          chunk_size: input.plan.chunkSize,
          total_chunk_count: input.plan.totalChunks,
        },
      }),
    },
    "TikTok yükleme başlatma"
  );
  if (!res.ok) throw await classifyResponse(res, "TikTok yükleme başlatma");
  const body = (await res.json()) as {
    data?: { publish_id?: string; upload_url?: string };
    error?: { code?: string };
  };
  if (body.error?.code && body.error.code !== "ok") {
    throw classifyCode(body.error.code, res.status, "TikTok yükleme başlatma");
  }
  if (!body.data?.publish_id || !body.data.upload_url) {
    throw new TikTokError("transient", "TikTok yükleme başlatma: boş yanıt");
  }
  return { publishId: body.data.publish_id, uploadUrl: body.data.upload_url };
}

/** Bir parçayı gönderir; `true` = dosya tamamlandı (201), `false` = devam (206). */
export async function putChunk(input: {
  uploadUrl: string;
  bytes: Uint8Array;
  start: number;
  size: number;
  contentType: string;
}): Promise<boolean> {
  const end = input.start + input.bytes.length - 1;
  const res = await call(
    input.uploadUrl,
    {
      method: "PUT",
      headers: {
        "Content-Type": input.contentType,
        "Content-Length": String(input.bytes.length),
        "Content-Range": `bytes ${input.start}-${end}/${input.size}`,
      },
      body: input.bytes as unknown as BodyInit,
    },
    "TikTok parça yükleme"
  );
  // 201 = dosya tamam, TikTok taslağı işlemeye başladı. Başlığına BİLEREK
  // bakılmaz: bu noktada fark edilen eksik taslağı geri alamaz, yeniden deneme
  // yalnızca kopya taslak açardı. Üstelik 201'in başlığı prod'da hiç
  // görülmedi; doğrulanmamış bir başlık okuması 2026-12-20'de her yüklemeyi
  // düşürdü. Son parçanın bütünlüğü gönderimden ÖNCE, işçideki R2 dilim
  // kontrolüyle sağlanıyor.
  if (res.status === 201) return true;
  if (res.status === 206) {
    // TikTok ara parçadan sonra o ana kadar ALDIĞI BAYT SAYISINI söylüyor:
    // `bytes 0-N/TOPLAM`'daki N son baytın sırası değil, adet (doküman: "the
    // number of bytes received so far"; prod: 16 MiB'lık ilk parçadan sonra
    // `bytes 0-16777216/…`). #125 N'i son bayt sanıp her yüklemeyi ilk
    // parçada "eksik" saydı (2026-12-20/21, 4 slot). Yüklemeyi yalnızca
    // kanıtlanmış EKSİK durdurur; fazlası ya da tanınmayan biçim eski
    // davranışa düşer (2xx'e güvenilir).
    const expected = input.start + input.bytes.length;
    const received = receivedBytes(res.headers.get("content-range"));
    if (received !== null && received < expected) {
      throw new TikTokIncompleteChunkError(
        `TikTok parçanın tamamını almadı: ${received}/${expected} bayt (HTTP 206)`,
        206
      );
    }
    return false;
  }
  // 403 = `upload_url`in süresi geçti; yeni yükleme açılmalı (geçici sayılır,
  // işçi yeniden denemede baştan başlatır). 416 = aralık kaydı; aynı.
  if (res.status === 403 || res.status === 416) {
    throw new TikTokError("transient", `TikTok parça yükleme: HTTP ${res.status}`, res.status);
  }
  throw await classifyResponse(res, "TikTok parça yükleme");
}

/** `bytes 0-1234/5000` → 1234 (TikTok'un aldığı bayt SAYISI); biçim tanınmazsa `null` (yokmuş gibi). */
export function receivedBytes(header: string | null): number | null {
  const m = header?.match(/bytes\s+\d+-(\d+)\/\d+/i);
  return m ? Number(m[1]) : null;
}

export type TikTokPostStatus =
  | { state: "processing"; uploadedBytes: number | null }
  | { state: "delivered" }
  | { state: "failed"; error: TikTokError };

/**
 * Gönderimin durumu. `SEND_TO_USER_INBOX` = taslak müşterinin gelen kutusunda
 * (bizim işimiz bitti); `PUBLISH_COMPLETE` = müşteri taslağı zaten yayınladı.
 * İkisi de "gönderildi". Başarısızlığın `fail_reason`ı sınıflandırılır.
 */
export async function fetchPostStatus(accessToken: string, publishId: string): Promise<TikTokPostStatus> {
  const res = await call(
    STATUS_URL,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ publish_id: publishId }),
    },
    "TikTok durum sorgusu"
  );
  if (!res.ok) throw await classifyResponse(res, "TikTok durum sorgusu");
  const body = (await res.json()) as {
    data?: { status?: string; fail_reason?: string; uploaded_bytes?: number };
  };
  const status = body.data?.status;
  if (status === "SEND_TO_USER_INBOX" || status === "PUBLISH_COMPLETE") return { state: "delivered" };
  if (status === "FAILED") {
    return { state: "failed", error: classifyFailReason(body.data?.fail_reason ?? null) };
  }
  return {
    state: "processing",
    uploadedBytes: typeof body.data?.uploaded_bytes === "number" ? body.data.uploaded_bytes : null,
  };
}

/** `fail_reason` tablosu (Get Post Status): hangisi geliştiricinin, hangisi hesabın. */
export function classifyFailReason(reason: string | null): TikTokError {
  const detail = `TikTok gönderimi başarısız${reason ? ` (${reason})` : ""}`;
  if (reason === "auth_removed") return new TikTokError("auth", detail);
  if (reason && QUOTA_CODES.has(reason)) return new TikTokError("quota", detail);
  if (reason === "internal" || reason === "publish_cancelled" || reason === null) {
    return new TikTokError("transient", detail);
  }
  // Format/süre/kare hızı/boyut ve `spam_risk*`: aynı video yeniden gönderilse
  // de aynı cevabı alır.
  return new TikTokError("permanent", detail);
}
