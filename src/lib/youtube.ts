import { createHash, randomBytes } from "node:crypto";

/**
 * V13b (K37) — YouTube Data API v3 istemcisi. SDK yok, `fetch`: tek ihtiyaç
 * OAuth + `videos.insert`ın resumable yüklemesi; googleapis paketi yüzlerce
 * API'yi bundle'a sokardı.
 *
 * Sır disiplini (CLAUDE.md): hata metinleri token, kod ya da imzalı adres
 * TAŞIMAZ — yalnızca HTTP durumu ve Google'ın `reason`/`error` kodu. Bu
 * metinler SlotRun'a, e-postaya ve loga gidiyor.
 *
 * Env: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` (ajans girişinin Google
 * projesinden AYRI bir proje — hassas `youtube.upload` kapsamının doğrulaması
 * ve YouTube kotası giriş akışını etkilemesin). Boşsa YouTube yapılandırılmamış
 * sayılır: portal kartı bağla düğmesi göstermez, tick YouTube slotu üretmez.
 */

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true";
const UPLOAD_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";

/** Yükleme izni + kanal adını okumak için salt okuma. */
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];

/** Google resumable yüklemede parça boyu 256 KiB'in katı olmalı; 8 MiB bellek/istek dengesi. */
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

export const YOUTUBE_TITLE_MAX = 100;

/**
 * Günde kaç YouTube yüklemesi (TÜM müşteriler toplamı). `videos.insert`
 * 1.600 birim, varsayılan proje kotası 10.000 → 6. Kota artışı gelince env
 * ile yükseltilir; portal saat sayısını da bununla sınırlar.
 */
export function youtubeDailyLimit(): number {
  const parsed = Number(process.env.YOUTUBE_DAILY_UPLOAD_LIMIT);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 6;
}

/** YouTube kotası Pasifik saatiyle gece yarısı sıfırlanır. */
export const YOUTUBE_QUOTA_TIMEZONE = "America/Los_Angeles";

export function youtubeConfigured(): boolean {
  return Boolean(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET);
}

function credentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new YouTubeError("config", "YouTube yapılandırılmamış");
  return { clientId, clientSecret };
}

// ─── Hatalar ───────────────────────────────────────────────────────────────

/**
 * Hata sınıfı, çağıranın NE yapacağını söyler:
 *   • `auth`      — izin geri alınmış (`invalid_grant`): kanal kopar, video harcanmaz.
 *   • `quota`     — günlük kota doldu: slot boş, video harcanmaz.
 *   • `permanent` — bu video bu kanala gitmeyecek (format, yükleme sınırı…).
 *   • `session`   — yükleme oturumu düşmüş (404/410): baştan açılır.
 *   • `transient` — ağ/5xx/429: yeniden denenir.
 *   • `config`    — env eksik.
 */
export type YouTubeErrorKind = "auth" | "quota" | "permanent" | "session" | "transient" | "config";

export class YouTubeError extends Error {
  constructor(
    readonly kind: YouTubeErrorKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "YouTubeError";
  }
}

/** Google gövdesinden yalnızca kod alanları — mesaj metni bile alınmaz (kullanıcı verisi yankılanabilir). */
async function errorReason(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as {
      error?: string | { errors?: { reason?: string }[]; status?: string };
    };
    if (typeof body.error === "string") return body.error;
    return body.error?.errors?.[0]?.reason ?? body.error?.status ?? null;
  } catch {
    return null;
  }
}

const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"]);
const PERMANENT_REASONS = new Set([
  "uploadLimitExceeded",
  "invalidTitle",
  "invalidDescription",
  "invalidCategoryId",
  "mediaBodyRequired",
  "badContent",
  "invalidVideoMetadata",
  "forbidden",
  "youtubeSignupRequired",
]);

export async function classifyResponse(res: Response, what: string): Promise<YouTubeError> {
  const reason = await errorReason(res);
  const detail = `${what}: HTTP ${res.status}${reason ? ` (${reason})` : ""}`;
  if (reason === "invalid_grant") return new YouTubeError("auth", detail, res.status);
  if (res.status === 401) return new YouTubeError("auth", detail, res.status);
  if (reason && QUOTA_REASONS.has(reason) && res.status === 403) {
    return new YouTubeError("quota", detail, res.status);
  }
  if (res.status === 404 || res.status === 410) return new YouTubeError("session", detail, res.status);
  if (res.status === 429 || res.status >= 500) return new YouTubeError("transient", detail, res.status);
  if (reason && PERMANENT_REASONS.has(reason)) return new YouTubeError("permanent", detail, res.status);
  if (res.status === 400 || res.status === 403) return new YouTubeError("permanent", detail, res.status);
  return new YouTubeError("transient", detail, res.status);
}

/** fetch'in kendisi patladı (DNS, TLS, zaman aşımı) — ayrıntı mesajı taşımaz. */
async function call(input: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new YouTubeError("transient", `${what}: ağ hatası`);
  }
}

// ─── OAuth ─────────────────────────────────────────────────────────────────

/** PKCE: verifier saklanır, challenge sağlayıcıya gider (RFC 7636, S256). */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizationUrl(input: { state: string; challenge: string; redirectUri: string }): string {
  const { clientId } = credentials();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    // `offline` + `consent`: refresh token her bağlamada yeniden verilsin —
    // Google onu yalnızca ilk onayda verir, kesip yeniden bağlayan müşteri
    // aksi hâlde refresh token'sız kalırdı.
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number };

export async function exchangeCode(input: {
  code: string;
  verifier: string;
  redirectUri: string;
}): Promise<{ accessToken: string; refreshToken: string }> {
  const { clientId, clientSecret } = credentials();
  const res = await call(
    TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: input.code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: input.redirectUri,
        grant_type: "authorization_code",
        code_verifier: input.verifier,
      }),
    },
    "Google token değişimi"
  );
  if (!res.ok) throw await classifyResponse(res, "Google token değişimi");
  const body = (await res.json()) as TokenResponse;
  if (!body.access_token || !body.refresh_token) {
    // `prompt=consent` varken olmamalı; olursa bağlantı işe yaramaz, kaydetme.
    throw new YouTubeError("auth", "Google token değişimi: refresh token dönmedi");
  }
  return { accessToken: body.access_token, refreshToken: body.refresh_token };
}

export async function refreshAccessToken(refreshToken: string): Promise<string> {
  const { clientId, clientSecret } = credentials();
  const res = await call(
    TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
      }),
    },
    "Google token yenileme"
  );
  if (!res.ok) throw await classifyResponse(res, "Google token yenileme");
  const body = (await res.json()) as TokenResponse;
  if (!body.access_token) throw new YouTubeError("transient", "Google token yenileme: boş yanıt");
  return body.access_token;
}

/** Best-effort: kanal kesilirken Google tarafındaki izni de düşürür. Throw etmez. */
export async function revokeToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchChannel(accessToken: string): Promise<{ id: string; title: string } | null> {
  const res = await call(
    CHANNELS_URL,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    "YouTube kanal bilgisi"
  );
  if (!res.ok) throw await classifyResponse(res, "YouTube kanal bilgisi");
  const body = (await res.json()) as { items?: { id?: string; snippet?: { title?: string } }[] };
  const item = body.items?.[0];
  if (!item?.id) return null;
  return { id: item.id, title: item.snippet?.title ?? "YouTube kanalı" };
}

// ─── Video bilgileri ───────────────────────────────────────────────────────

/**
 * YouTube başlığı: üretilmiş başlık, yoksa caption'ın ilk dolu satırı. `<` ve
 * `>` YouTube'da `invalidTitle` — kalıcı hataya düşmesin diye ayıklanır.
 *
 * Üretilmiş başlık V13b'den önceki caption'larda yok ve "her video her
 * platforma" ile o eski videolar da YouTube'a aktarılıyor, yani yedek yol
 * istisna değil olağan yol. Caption'ın ilk satırı çoğu zaman 100 karakteri
 * aşan bir paragraf; 2026-12-08'de iki Short "…Benim, y…" gibi kelime
 * ortasından kesik başlıkla yayınlandı. Bu yüzden uzun metin önce cümle,
 * sonra yan cümle sınırından kısaltılır; kelime ortasından kesmek son çare.
 */
export function videoTitle(youtubeTitle: string | null, caption: string): string {
  const source =
    youtubeTitle?.trim() ||
    caption
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith("#")) ||
    "Video";
  const clean = source.replace(/[<>]/g, "").replace(/\s+/g, " ").trim() || "Video";
  return clipTitle(clean);
}

/**
 * Bu kadar kısa bir parça başlık olarak bağlamsız kalır ("Merhaba!"); öyleyse
 * daha uzun ama "…"lı kesim yeğlenir.
 */
const TITLE_MIN_PIECE = 20;

function clipTitle(text: string): string {
  if (text.length <= YOUTUBE_TITLE_MAX) return text;

  // Cümle sonu: . ? ! (ardından kapanan tırnak/parantez olabilir), sonra boşluk
  // ve BÜYÜK harf ya da açılan tırnak. Büyük harf şartı alıntının içindeki
  // noktalamayı ayırmak için: `"Sana imreniyorum." cümlesini` cümle sonu DEĞİL.
  const sentenceEnd = /[.?!…]["”’')]*(?=\s+["“‘']?\p{Lu})/gu;
  const sentence = lastBoundary(text, sentenceEnd, true);
  if (sentence) return sentence;

  // Yan cümle sınırı: virgül, noktalı virgül, iki nokta — işaret başlığa girmez.
  const clauseEnd = /[,;:](?=\s)/g;
  const clause = lastBoundary(text, clauseEnd, false);
  if (clause) return clause;

  const cut = text.slice(0, YOUTUBE_TITLE_MAX - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace >= TITLE_MIN_PIECE ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
}

/** Sınıra kadar olan en uzun önek (≤ 100, ≥ TITLE_MIN_PIECE), yoksa null. */
function lastBoundary(text: string, pattern: RegExp, keepMark: boolean): string | null {
  let best: string | null = null;
  for (const match of text.matchAll(pattern)) {
    const end = match.index + (keepMark ? match[0].length : 0);
    if (end > YOUTUBE_TITLE_MAX) break;
    const piece = text.slice(0, end).trimEnd();
    if (piece.length >= TITLE_MIN_PIECE) best = piece;
  }
  return best;
}

/**
 * Caption'daki hashtag'lerden YouTube etiketleri: "#ingilizce" → "ingilizce".
 * YouTube etiketlerin toplamını 500 karakterle sınırlıyor (aşan yükleme
 * `invalidTags` ile reddedilir); sınıra kadar sırayla alınır, tekrarlar atılır.
 */
export function videoTags(caption: string): string[] {
  const tags: string[] = [];
  let total = 0;
  for (const match of caption.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const tag = match[1];
    if (tags.some((t) => t.toLocaleLowerCase("tr") === tag.toLocaleLowerCase("tr"))) continue;
    // Virgül ayracı da sayılıyor; temkinli pay.
    if (total + tag.length + 2 > 480) break;
    tags.push(tag);
    total += tag.length + 2;
  }
  return tags;
}

/** Açıklama 5000 bayt sınırlı; `<`/`>` başlıktaki gerekçeyle çıkarılır. */
export function videoDescription(caption: string): string {
  const clean = caption.replace(/[<>]/g, "");
  const bytes = new TextEncoder().encode(clean);
  if (bytes.length <= 4900) return clean;
  return new TextDecoder().decode(bytes.slice(0, 4900)).replace(/�+$/, "");
}

// ─── Resumable yükleme ─────────────────────────────────────────────────────

/**
 * Yükleme meta verisi (2026-12-07): kategori "Eğitim" (27; eskiden "Kişiler
 * ve Bloglar" 22 — kanal bir İngilizce öğretmeninin, YouTube öneride
 * kategoriyi kullanıyor), dil Türkçe (açıklama ve konuşma), etiketler
 * caption'ın hashtag'lerinden. `containsSyntheticMedia: false`: içerik
 * gerçek çekim; YouTube yeni yüklemelerde bunu da soruyor.
 */
export const UPLOAD_CATEGORY_ID = "27";
export const UPLOAD_LANGUAGE = "tr";

export async function startUpload(input: {
  accessToken: string;
  size: number;
  contentType: string;
  title: string;
  description: string;
  tags?: string[];
}): Promise<string> {
  const res = await call(
    UPLOAD_URL,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(input.size),
        "X-Upload-Content-Type": input.contentType,
      },
      body: JSON.stringify({
        snippet: {
          title: input.title,
          description: input.description,
          categoryId: UPLOAD_CATEGORY_ID,
          defaultLanguage: UPLOAD_LANGUAGE,
          defaultAudioLanguage: UPLOAD_LANGUAGE,
          ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
        },
        // Açık bildirim şart: YouTube çocuklara yönelik içerik sorusunu
        // cevapsız bırakan yüklemeyi kısıtlıyor.
        status: {
          privacyStatus: "public",
          selfDeclaredMadeForKids: false,
          containsSyntheticMedia: false,
          embeddable: true,
          publicStatsViewable: true,
          license: "youtube",
        },
      }),
    },
    "YouTube yükleme oturumu"
  );
  if (!res.ok) throw await classifyResponse(res, "YouTube yükleme oturumu");
  const location = res.headers.get("location");
  if (!location) throw new YouTubeError("transient", "YouTube yükleme oturumu: adres dönmedi");
  return location;
}

export type UploadProgress = { done: true; videoId: string } | { done: false; nextByte: number };

/** 308 yanıtının `Range: bytes=0-N` başlığından sıradaki bayt. Başlık yoksa hiçbir şey alınmamış. */
export function nextByteFromRange(range: string | null): number {
  const match = range ? /bytes=0-(\d+)/.exec(range) : null;
  return match ? Number(match[1]) + 1 : 0;
}

async function progressFrom(res: Response, what: string): Promise<UploadProgress> {
  if (res.status === 308) return { done: false, nextByte: nextByteFromRange(res.headers.get("range")) };
  if (res.status === 200 || res.status === 201) {
    const body = (await res.json()) as { id?: string };
    if (!body.id) throw new YouTubeError("transient", `${what}: video kimliği dönmedi`);
    return { done: true, videoId: body.id };
  }
  throw await classifyResponse(res, what);
}

/**
 * Yükleme oturumuna "ne kadarını aldın" sorusu. Bağlantı kopmuş, fonksiyon
 * süresi dolmuş ya da sonucu DB'ye yazamamış bir denemenin devamı buradan
 * başlar: tamamlandıysa video kimliği döner — baştan yüklemek mükerrer video
 * demekti.
 */
export async function queryUpload(uploadUri: string, accessToken: string, size: number): Promise<UploadProgress> {
  const res = await call(
    uploadUri,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Length": "0",
        "Content-Range": `bytes */${size}`,
      },
    },
    "YouTube yükleme durumu"
  );
  return progressFrom(res, "YouTube yükleme durumu");
}

export async function uploadChunk(input: {
  uploadUri: string;
  accessToken: string;
  start: number;
  bytes: Uint8Array;
  size: number;
}): Promise<UploadProgress> {
  const end = input.start + input.bytes.length - 1;
  const res = await call(
    input.uploadUri,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Length": String(input.bytes.length),
        "Content-Range": `bytes ${input.start}-${end}/${input.size}`,
      },
      // TS'in DOM tipleri `Uint8Array<ArrayBufferLike>`i BodyInit saymıyor;
      // çalışma zamanında Node'un fetch'i baytları olduğu gibi gönderiyor.
      body: input.bytes as unknown as BodyInit,
    },
    "YouTube yükleme parçası"
  );
  return progressFrom(res, "YouTube yükleme parçası");
}

export function youtubeVideoUrl(videoId: string): string {
  return `https://youtube.com/shorts/${encodeURIComponent(videoId)}`;
}
