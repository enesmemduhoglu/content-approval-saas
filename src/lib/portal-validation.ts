import { AD_GAP_MAX, AD_GAP_MIN } from "@/lib/ads";
import {
  ALLOWED_VIDEO_TYPES,
  CAPTION_MAX_LENGTH,
  MAX_VIDEO_BYTES,
  validateVideoUpload,
} from "@/lib/validation";

/**
 * Video kuyruğu (V3) — portal isteklerinin doğrulaması.
 *
 * `validation.ts`'e eklenmedi: o dosya V2/V4 ile paralel değişebilecek ortak
 * bir yüzey; portalın kuralları kendi dosyasında durursa birleştirme çakışması
 * doğmaz. Video tipi/boyutu için yine `validation.ts` tek kaynak.
 */

export type FieldError = { error: string; field: string };

// ─── Ayarlar ────────────────────────────────────────────────────────────────

export const MAX_SLOTS = 6;
const SLOT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type PublishSettingsInput = {
  slots: string[];
  /**
   * V8 — yayın günleri (ISO, 1 = Pazartesi … 7 = Pazar), sıralı ve tekrarsız.
   * `undefined`: istek alanı hiç taşımadı (V8 öncesi istemci) — kayıtta
   * mevcut değer korunur, yeni satırda şema varsayılanı (tüm günler) gelir.
   */
  days?: number[];
  timezone: string;
  paused: boolean;
  notifyEmail: string | null;
};

/**
 * IANA saat dilimi mi? `Intl` kendi veritabanına sorulur: elle tutulan bir
 * liste tick'in kullandığı çalışma zamanıyla ayrışabilirdi — liste kabul edip
 * `Intl` reddederse slot hesabı canlıda patlardı.
 */
export function isValidTimezone(value: string): boolean {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function validatePublishSettings(
  body: unknown
): { ok: true; value: PublishSettingsInput } | ({ ok: false } & FieldError) {
  const input = (body ?? {}) as Record<string, unknown>;

  const { slots } = input;
  if (!Array.isArray(slots) || slots.length < 1 || slots.length > MAX_SLOTS) {
    return { ok: false, field: "slots", error: `1 ile ${MAX_SLOTS} arasında yayın saati seç` };
  }
  for (const slot of slots) {
    if (typeof slot !== "string" || !SLOT_RE.test(slot)) {
      return { ok: false, field: "slots", error: `Geçersiz saat: ${String(slot)} (SS:DD olmalı)` };
    }
  }
  if (new Set(slots).size !== slots.length) {
    return { ok: false, field: "slots", error: "Aynı saat iki kez seçilemez" };
  }
  // "HH:MM" sıfır dolgulu olduğu için metin sıralaması saat sıralamasıdır.
  // İstemciden sıralı gelmesini şart koşmak yerine burada sıralanıyor: kural
  // "saklanan dizi sıralı" — tick ve e-postalar buna güvenebilsin.
  const sorted = [...(slots as string[])].sort();

  // Yayın günleri (K28). Alan hiç gelmediyse dokunulmaz: açık bir sekmede
  // kalmış eski form "Kaydet"e basınca kullanıcının gün seçimini sessizce
  // "her gün"e çevirmesin. `null` ise "gönderildi ama geçersiz" sayılır.
  let days: number[] | undefined;
  if (input.days !== undefined) {
    const raw = input.days;
    if (!Array.isArray(raw) || raw.length === 0) {
      // Boş dizi "hiç yayın yok" demek olurdu; onun yolu `paused` — iki ayrı
      // "kapalı" hâli olmasın.
      return {
        ok: false,
        field: "days",
        error: "En az bir yayın günü seç — hiç yayın istemiyorsan Yayını duraklat",
      };
    }
    if (!raw.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7)) {
      return { ok: false, field: "days", error: "Geçersiz gün (1 = Pazartesi … 7 = Pazar olmalı)" };
    }
    if (new Set(raw).size !== raw.length) {
      return { ok: false, field: "days", error: "Aynı gün iki kez seçilemez" };
    }
    days = [...(raw as number[])].sort((a, b) => a - b);
  }

  const { timezone } = input;
  if (typeof timezone !== "string" || !isValidTimezone(timezone)) {
    return { ok: false, field: "timezone", error: "Geçersiz saat dilimi" };
  }
  // `requireApproval` artık okunmuyor (K33): portalda onay yok. Önbellekteki
  // eski PWA alanı göndermeye devam edebilir; 400 yerine yok sayılır ki eski
  // istemci ayarlarını kaydedebilsin.
  if (typeof input.paused !== "boolean") {
    return { ok: false, field: "paused", error: "Duraklatma ayarı açık ya da kapalı olmalı" };
  }
  let notifyEmail: string | null = null;
  if (input.notifyEmail !== undefined && input.notifyEmail !== null && input.notifyEmail !== "") {
    if (
      typeof input.notifyEmail !== "string" ||
      input.notifyEmail.length > 254 ||
      !EMAIL_RE.test(input.notifyEmail.trim())
    ) {
      return { ok: false, field: "notifyEmail", error: "Geçerli bir e-posta adresi gir" };
    }
    notifyEmail = input.notifyEmail.trim();
  }

  return {
    ok: true,
    value: {
      slots: sorted,
      ...(days ? { days } : {}),
      timezone,
      paused: input.paused,
      notifyEmail,
    },
  };
}

// ─── V13b — YouTube/TikTok saatleri ─────────────────────────────────────────

/**
 * Aynı platformun iki slotu arasında en az bu kadar: YouTube'a bir yükleme
 * birkaç dakika sürüyor; daha sık slot, öncekinin bitmesini beklemeden yeni
 * seçim yapıp aynı gün kuralını zorlardı.
 */
export const MIN_PLATFORM_SLOT_GAP_MIN = 30;

export type PlatformScheduleInput = {
  platform: "youtube" | "tiktok";
  /** ISO hafta günleri, sıralı. Boş = bu platform kapalı. */
  days: number[];
  slots: string[];
};

const toMinutes = (slot: string) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3, 5));

export function validatePlatformSchedule(
  body: unknown,
  limits: { youtube: number; tiktok: number }
): { ok: true; value: PlatformScheduleInput } | ({ ok: false } & FieldError) {
  const input = (body ?? {}) as Record<string, unknown>;
  const platform = input.platform;
  if (platform !== "youtube" && platform !== "tiktok") {
    return { ok: false, field: "platform", error: "Bilinmeyen platform" };
  }
  // Instagram formunun aksine gün alanı ZORUNLU ve boş olabilir: aç/kapa
  // anahtarı kalktı (2026-12-07), "gün seçmemek" kapatmanın kendisi. Alanı
  // hiç göndermeyen istemci yok — kart bu sürümle birlikte doğdu.
  const rawDays = input.days;
  if (
    !Array.isArray(rawDays) ||
    !rawDays.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7)
  ) {
    return { ok: false, field: "days", error: "Geçersiz gün (1 = Pazartesi … 7 = Pazar olmalı)" };
  }
  if (new Set(rawDays).size !== rawDays.length) {
    return { ok: false, field: "days", error: "Aynı gün iki kez seçilemez" };
  }
  const days = [...(rawDays as number[])].sort((a, b) => a - b);
  const max = limits[platform];
  const { slots } = input;
  if (!Array.isArray(slots) || slots.length > max) {
    return {
      ok: false,
      field: "slots",
      error:
        platform === "youtube"
          ? `Günde en fazla ${max} saat (YouTube'un günlük yükleme sınırı)`
          : `En fazla ${max} saat seçilebilir`,
    };
  }
  for (const slot of slots) {
    if (typeof slot !== "string" || !SLOT_RE.test(slot)) {
      return { ok: false, field: "slots", error: `Geçersiz saat: ${String(slot)} (SS:DD olmalı)` };
    }
  }
  if (new Set(slots).size !== slots.length) {
    return { ok: false, field: "slots", error: "Aynı saat iki kez seçilemez" };
  }
  const sorted = [...(slots as string[])].sort();
  // Gece yarısını aşan aralık da sayılır: 23:50 ile 00:10 arası 20 dakika.
  for (let i = 0; i < sorted.length && sorted.length > 1; i += 1) {
    const a = toMinutes(sorted[i]);
    const b = i + 1 < sorted.length ? toMinutes(sorted[i + 1]) : toMinutes(sorted[0]) + 24 * 60;
    if (b - a < MIN_PLATFORM_SLOT_GAP_MIN) {
      return {
        ok: false,
        field: "slots",
        error: `İki saat arasında en az ${MIN_PLATFORM_SLOT_GAP_MIN} dakika olmalı`,
      };
    }
  }
  return { ok: true, value: { platform, days, slots: sorted } };
}

// ─── Yükleme ────────────────────────────────────────────────────────────────

/**
 * Tek istekte başlatılabilecek dosya sayısı — toplu yükleme (50 video) tek
 * istekte sığsın. İstemci seçicisi de bu sabiti kullanıyor (`MAX_FILES`):
 * ayrı sayılar ayrışınca seçici kabul edip sunucu 400 dönüyordu.
 * Toplam yer bu sayıyla değil depolama tavanıyla sınırlı (K35).
 */
export const MAX_FILES_PER_UPLOAD = 50;
export const FRAME_COUNT = 6;
/** Tarayıcının çıkardığı JPEG kare için üst sınır; daha büyüğü kareye benzemiyor. */
export const MAX_FRAME_BYTES = 2 * 1024 * 1024;

/**
 * `name` kaynak dosyanın adı — yalnızca "aynı video" uyarısında bilgi
 * (`Post.sourceName`). İsteğe bağlı: eski istemci göndermez, geçersizse
 * (metin değil) yok sayılır, yüklemeyi hiçbir zaman düşürmez.
 */
export type UploadFileInput = { contentType: string; size: number; ext: string; name?: string };

/**
 * V13c — yüklemenin hedefi. Alan yoksa `queue`: arşiv seçimini bilmeyen eski
 * PWA önbelleği bugünkü gibi kuyruğa yüklesin. Bilinmeyen değer reddedilir —
 * yanlış yazılmış bir hedef sessizce kuyruğa düşüp Instagram'a gitmesin.
 */
export type UploadTarget = "queue" | "archive";

function uploadTarget(body: unknown): UploadTarget | null {
  const target = (body as { target?: unknown } | null)?.target;
  if (target === undefined) return "queue";
  return target === "queue" || target === "archive" ? target : null;
}

/** Kaynak dosya adı için üst sınır; iOS adları kısa, sınır kötüye kullanıma karşı. */
export const MAX_SOURCE_NAME = 200;

export function sourceName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().slice(0, MAX_SOURCE_NAME);
  return name || undefined;
}

export function validateUploadFiles(
  body: unknown
): { ok: true; files: UploadFileInput[]; target: UploadTarget } | ({ ok: false } & FieldError) {
  const target = uploadTarget(body);
  if (!target) return { ok: false, field: "target", error: "Kuyruğa ya da arşive yüklenebilir" };
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, field: "files", error: "En az bir video seç" };
  }
  if (files.length > MAX_FILES_PER_UPLOAD) {
    return {
      ok: false,
      field: "files",
      error: `Tek seferde en fazla ${MAX_FILES_PER_UPLOAD} video yüklenebilir`,
    };
  }
  const out: UploadFileInput[] = [];
  for (const file of files) {
    const { contentType, size, name } = (file ?? {}) as {
      contentType?: unknown;
      size?: unknown;
      name?: unknown;
    };
    const error = validateVideoUpload(contentType, size);
    if (error) return { ok: false, field: "files", error };
    const source = sourceName(name);
    out.push({
      contentType: contentType as string,
      size: size as number,
      ext: ALLOWED_VIDEO_TYPES[contentType as string],
      ...(source ? { name: source } : {}),
    });
  }
  return { ok: true, files: out, target };
}

/**
 * "Aynı video" kontrolünün girdisi: `[{ size, name? }]`. Tür kontrolü yok —
 * kontrol yalnızca eşleşme arar; geçersiz dosya zaten yükleme isteğinde
 * reddedilecek. Üst boyut sınırı ise şart: `Post.sourceSize` INT4, 2 GiB'ı aşan
 * değer sorguda Prisma hatasına (500) döner; video sınırının üstünde eş de
 * olamaz. Sayı sınırı aynı.
 */
export function validateDuplicateCheck(
  body: unknown
):
  | { ok: true; files: { size: number; name?: string }[]; target: UploadTarget }
  | ({ ok: false } & FieldError) {
  const target = uploadTarget(body);
  if (!target) return { ok: false, field: "target", error: "Kuyruğa ya da arşive yüklenebilir" };
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES_PER_UPLOAD) {
    return { ok: false, field: "files", error: "Geçersiz dosya listesi" };
  }
  const out: { size: number; name?: string }[] = [];
  for (const file of files) {
    const { size, name } = (file ?? {}) as { size?: unknown; name?: unknown };
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > MAX_VIDEO_BYTES) {
      return { ok: false, field: "files", error: "Geçersiz dosya boyutu" };
    }
    const source = sourceName(name);
    out.push({ size, ...(source ? { name: source } : {}) });
  }
  return { ok: true, files: out, target };
}

// ─── Çok parçalı yükleme (V7b) ─────────────────────────────────────────────

/**
 * Bu boyuttan büyük video çok parçalı yüklenir. Altında tek PUT kalıyor:
 * 16 MB telefonda birkaç saniyelik bir yükleme — kopsa bile baştan göndermek
 * ucuz, parça başına ek istek (imza + ETag toplama) ise boşa karmaşa. Eşik
 * ≥ 2 parça demek; tek parçalık bir çok parçalı yükleme hiçbir şey kazandırmaz.
 */
export const MULTIPART_THRESHOLD_BYTES = 16 * 1024 * 1024;
/**
 * Parça boyutu. S3/R2 alt sınırı 5 MB (son parça hariç). 8 MB: 150 MB ≈ 19
 * parça; kopan bir parça telefonda en fazla birkaç saniyelik iş kaybettirir,
 * parça sayısı da imza isteğini küçük tutar.
 */
export const MULTIPART_PART_SIZE = 8 * 1024 * 1024;
/**
 * Kabul edilen en büyük parça numarası. S3 protokolü 10000'e izin veriyor ama
 * video sınırı (300 MB) 8 MB'lık parçalarla 38 parçaya sığıyor; sınırı
 * burada tutmak, sızmış bir oturumun binlerce parça imzalatıp R2'ye
 * tamamlanmamış (görünmez) veri yığmasını keser.
 */
export const MAX_PART_NUMBER = Math.ceil(MAX_VIDEO_BYTES / MULTIPART_PART_SIZE);
/** Tek imza isteğinde en fazla bu kadar parça — yanıt küçük, URL'ler taze kalsın. */
export const MAX_PARTS_PER_SIGN = 20;

const isPartNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_PART_NUMBER;

export function validatePartNumbers(
  body: unknown
): { ok: true; partNumbers: number[]; includeFrames: boolean } | ({ ok: false } & FieldError) {
  const input = (body ?? {}) as { partNumbers?: unknown; includeFrames?: unknown };
  const { partNumbers } = input;
  if (!Array.isArray(partNumbers) || partNumbers.length === 0) {
    return { ok: false, field: "partNumbers", error: "En az bir parça numarası gerekli" };
  }
  if (partNumbers.length > MAX_PARTS_PER_SIGN) {
    return {
      ok: false,
      field: "partNumbers",
      error: `Tek istekte en fazla ${MAX_PARTS_PER_SIGN} parça imzalanır`,
    };
  }
  if (!partNumbers.every(isPartNumber)) {
    return { ok: false, field: "partNumbers", error: `Parça numarası 1–${MAX_PART_NUMBER} arası tam sayı olmalı` };
  }
  if (new Set(partNumbers).size !== partNumbers.length) {
    return { ok: false, field: "partNumbers", error: "Aynı parça iki kez istenemez" };
  }
  if (input.includeFrames !== undefined && typeof input.includeFrames !== "boolean") {
    return { ok: false, field: "includeFrames", error: "includeFrames açık ya da kapalı olmalı" };
  }
  return { ok: true, partNumbers, includeFrames: input.includeFrames === true };
}

/**
 * ETag biçimi bilerek gevşek (bugün R2'de tırnaklı 32 hane hex): biçimi
 * sıkı tutmak R2 bir gün başka bir biçim döndürdüğünde bütün büyük
 * yüklemeleri kırardı. Asıl doğrulamayı R2 yapıyor — tutmayan ETag'e
 * `InvalidPart` döner (gerçek bucket'ta denendi). Buradaki kapı yalnızca
 * gövdeye keyfi metin taşınmasını kesiyor.
 */
const ETAG_RE = /^"?[A-Za-z0-9-]{1,128}"?$/;

/**
 * `complete` gövdesindeki parça listesi. Liste 1..N kesintisiz olmalı: istemci
 * parçaları 1'den başlayarak sırayla bölüyor, yani bir boşluk "o parça hiç
 * yüklenmedi" demek. R2 boşluklu listeyi birleştirirdi — ortası eksik bir
 * video olarak. Onu kuyruğa sokmak yerine burada 400.
 *
 * `uploadId` gövdeden OKUNMAZ; kaynağı her zaman `Post.uploadId`.
 */
export function validateCompleteParts(
  value: unknown
): { ok: true; parts: { partNumber: number; etag: string }[] } | ({ ok: false } & FieldError) {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, field: "parts", error: "Yüklenen parçaların listesi gerekli" };
  }
  if (value.length > MAX_PART_NUMBER) {
    return { ok: false, field: "parts", error: "Parça sayısı sınırı aştı" };
  }
  const parts: { partNumber: number; etag: string }[] = [];
  for (const item of value) {
    const { partNumber, etag } = (item ?? {}) as { partNumber?: unknown; etag?: unknown };
    if (!isPartNumber(partNumber)) {
      return { ok: false, field: "parts", error: "Geçersiz parça numarası" };
    }
    if (typeof etag !== "string" || !ETAG_RE.test(etag)) {
      return { ok: false, field: "parts", error: `${partNumber}. parçanın ETag'i geçersiz` };
    }
    parts.push({ partNumber, etag });
  }
  parts.sort((a, b) => a.partNumber - b.partNumber);
  for (const [index, part] of parts.entries()) {
    if (part.partNumber !== index + 1) {
      return {
        ok: false,
        field: "parts",
        error:
          part.partNumber === index
            ? `${part.partNumber}. parça iki kez gönderildi`
            : `${index + 1}. parça eksik — yükleme tamamlanmamış`,
      };
    }
  }
  return { ok: true, parts };
}

/**
 * `complete` gövdesindeki isteğe bağlı kare raporu (istemci:
 * frames-client `FramesReport`). Yalnızca teşhis için — kareler yine R2'ye
 * HEAD atılarak bulunuyor, bu rapora güvenilip hiçbir şey yazılmıyor. Yine de
 * sıkı: uyarı e-postasına giren her alan burada biçimlenmiş olmalı, gövdeye
 * keyfi metin taşınamasın.
 */
const FRAME_ERROR_RE = /^[a-z][a-z-]{0,31}$/;
const FRAMES_REPORT_KEYS = new Set(["extracted", "uploadFailed", "error"]);

export type FramesReportInput = { extracted: number; uploadFailed: number; error?: string };

export function validateFramesReport(
  value: unknown
): { ok: true; report: FramesReportInput | null } | ({ ok: false } & FieldError) {
  if (value === undefined) return { ok: true, report: null };
  const invalid = { ok: false as const, field: "frames", error: "Kare raporu geçersiz" };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !FRAMES_REPORT_KEYS.has(key))) return invalid;
  const count = (n: unknown): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= FRAME_COUNT;
  const { extracted, uploadFailed, error } = input;
  if (!count(extracted) || !count(uploadFailed) || uploadFailed > extracted) return invalid;
  if (error !== undefined && (typeof error !== "string" || !FRAME_ERROR_RE.test(error))) return invalid;
  return {
    ok: true,
    report: error === undefined ? { extracted, uploadFailed } : { extracted, uploadFailed, error },
  };
}

// ─── Diğer ──────────────────────────────────────────────────────────────────

export const REGENERATE_NOTE_MAX = 500;

export function validateRegenerateNote(value: unknown): { ok: true; note?: string } | ({ ok: false } & FieldError) {
  if (value === undefined || value === null || value === "") return { ok: true };
  if (typeof value !== "string") return { ok: false, field: "note", error: "Not metin olmalı" };
  const note = value.trim();
  if (note.length > REGENERATE_NOTE_MAX) {
    return { ok: false, field: "note", error: `Not en fazla ${REGENERATE_NOTE_MAX} karakter olabilir` };
  }
  return note ? { ok: true, note } : { ok: true };
}

export function validateMoveTarget(
  body: unknown
): { ok: true; beforeId?: string; afterId?: string } | ({ ok: false } & FieldError) {
  const { beforeId, afterId } = (body ?? {}) as { beforeId?: unknown; afterId?: unknown };
  const isId = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
  if (beforeId !== undefined && beforeId !== null && !isId(beforeId)) {
    return { ok: false, field: "beforeId", error: "Geçersiz hedef" };
  }
  if (afterId !== undefined && afterId !== null && !isId(afterId)) {
    return { ok: false, field: "afterId", error: "Geçersiz hedef" };
  }
  if (!beforeId && !afterId) {
    return { ok: false, field: "beforeId", error: "Taşımak için bir komşu video gerekli" };
  }
  return {
    ok: true,
    beforeId: (beforeId as string | undefined) || undefined,
    afterId: (afterId as string | undefined) || undefined,
  };
}

// ─── Bildirim aboneliği (V7c) ──────────────────────────────────────────────

/** Gerçek endpoint'ler ~150–250 karakter (Apple, FCM); pay bırakılmış tavan. */
export const MAX_PUSH_ENDPOINT_LENGTH = 1000;

/**
 * İzinli push servisleri. Neden liste: sunucu bildirim gönderirken bu adrese
 * kendisi POST atıyor. Serbest bir `https://` adresi kabul etmek, oturum açmış
 * herhangi bir kullanıcıya sunucudan istediği adrese istek attırma (SSRF)
 * imkânı verirdi. Tarayıcıların kullandığı servisler az ve sabit:
 * Apple (Safari/iOS), Google FCM (Chrome, Android), Mozilla (Firefox),
 * Microsoft WNS (Edge). Eşleşme alan adı sınırında: "evilfcm.googleapis.com"
 * gibi bir önek geçmez, "fcm.googleapis.com.evil.com" hiç geçmez.
 */
const PUSH_HOST_SUFFIXES = [
  "push.apple.com",
  "fcm.googleapis.com",
  "android.googleapis.com",
  "push.services.mozilla.com",
  "notify.windows.com",
];

export function isAllowedPushEndpoint(value: string): boolean {
  if (value.length > MAX_PUSH_ENDPOINT_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** base64url (dolgulu ya da dolgusuz) — `PushSubscription.toJSON().keys` biçimi. */
const B64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string };

/**
 * `pushManager.subscribe()` sonucunun `toJSON()`u: `{ endpoint, keys: { p256dh, auth } }`.
 * p256dh 65 baytlık P-256 açık anahtarı (base64url ~87 karakter), auth 16 bayt
 * (~22 karakter); uzunluk aralıkları dolgulu/dolgusuz iki biçimi de kapsıyor.
 */
export function validatePushSubscription(
  body: unknown
): { ok: true; value: PushSubscriptionInput } | ({ ok: false } & FieldError) {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Geçersiz istek", field: "body" };
  }
  const { endpoint, keys } = body as { endpoint?: unknown; keys?: unknown };
  if (typeof endpoint !== "string" || !isAllowedPushEndpoint(endpoint)) {
    return { ok: false, error: "Geçersiz bildirim adresi", field: "endpoint" };
  }
  const { p256dh, auth } = (keys && typeof keys === "object" ? keys : {}) as {
    p256dh?: unknown;
    auth?: unknown;
  };
  if (typeof p256dh !== "string" || !B64URL_RE.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) {
    return { ok: false, error: "Geçersiz anahtar", field: "keys.p256dh" };
  }
  if (typeof auth !== "string" || !B64URL_RE.test(auth) || auth.length < 16 || auth.length > 32) {
    return { ok: false, error: "Geçersiz anahtar", field: "keys.auth" };
  }
  return { ok: true, value: { endpoint, p256dh, auth } };
}

// ─── Reklam (V12, K36) ──────────────────────────────────────────────────────

/** Instagram'ın görsel tavanı 8 MB; daha büyüğünü seçici zaten JPEG'e yeniden kodluyor. */
export const MAX_AD_BYTES = 8 * 1024 * 1024;
/** Instagram `image_url` yalnızca JPEG kabul ediyor. */
export const AD_CONTENT_TYPE = "image/jpeg";
/** Instagram besleme oranı sınırları (en/boy): 4:5 dikey … 1.91:1 yatay. */
export const AD_MIN_RATIO = 0.8;
export const AD_MAX_RATIO = 1.91;
/** Instagram 30'dan fazla hashtag'li caption'ı reddediyor. */
export const MAX_AD_HASHTAGS = 30;

/** Oran Instagram sınırında mı? Kayan nokta için binde birlik pay (2160×2700 = 0.8 tam). */
export function adRatioOk(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const ratio = width / height;
  return ratio >= AD_MIN_RATIO - 0.001 && ratio <= AD_MAX_RATIO + 0.001;
}

/**
 * Reklam metni (varsayılan ya da reklama özel). `required: false` iken boş
 * metin geçerli ve `""` döner: reklama özel metin boşsa varsayılan kullanılır.
 */
export function validateAdCaption(
  value: unknown,
  opts: { required: boolean }
): { ok: true; caption: string } | { ok: false; error: string } {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") return { ok: false, error: "Metin geçersiz" };
  const caption = value.trim();
  if (!caption) {
    return opts.required ? { ok: false, error: "Reklam metni boş olamaz" } : { ok: true, caption: "" };
  }
  if (caption.length > CAPTION_MAX_LENGTH) {
    return { ok: false, error: `Metin en fazla ${CAPTION_MAX_LENGTH} karakter olabilir` };
  }
  const hashtags = caption.match(/#[^\s#]+/g)?.length ?? 0;
  if (hashtags > MAX_AD_HASHTAGS) {
    return { ok: false, error: `Instagram en fazla ${MAX_AD_HASHTAGS} hashtag kabul ediyor` };
  }
  return { ok: true, caption };
}

export type AdSettingsFields = {
  adsEnabled: boolean;
  adSlot: string;
  adMinGap: number;
  adMaxGap: number;
  adCaption: string | null;
};

/** Yazılan satır: kullanıcının alanları + route'un hesapladığı sayaç (`counterOnSave`). */
export type AdSettingsInput = AdSettingsFields & { adNextAfter?: number; adCountFrom?: Date };

/**
 * Reklam ayarları. Sabit mod ("her 5 videoda bir") istemcide min = max olarak
 * gelir; sunucu için iki mod yok, yalnızca aralık. `videoSlots` kayıtlı video
 * saatleri: reklam saati onlardan biriyle aynı olamaz — teknik olarak çalışırdı
 * (SlotRun `kind` ayırıyor) ama aynı dakikada iki post profilde spam gibi durur.
 */
export function validateAdSettings(
  body: unknown,
  videoSlots: string[]
): { ok: true; value: AdSettingsFields } | ({ ok: false } & FieldError) {
  const input = (body ?? {}) as Record<string, unknown>;

  if (typeof input.adsEnabled !== "boolean") {
    return { ok: false, field: "adsEnabled", error: "Reklam açık ya da kapalı olmalı" };
  }
  const { adSlot } = input;
  if (typeof adSlot !== "string" || !SLOT_RE.test(adSlot)) {
    return { ok: false, field: "adSlot", error: "Geçersiz reklam saati (SS:DD olmalı)" };
  }
  if (videoSlots.includes(adSlot)) {
    return { ok: false, field: "adSlot", error: "Reklam saati video yayın saatlerinden farklı olmalı" };
  }
  const gap = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= AD_GAP_MIN && value <= AD_GAP_MAX;
  if (!gap(input.adMinGap) || !gap(input.adMaxGap)) {
    return {
      ok: false,
      field: "adMinGap",
      error: `Video sayısı ${AD_GAP_MIN} ile ${AD_GAP_MAX} arasında olmalı`,
    };
  }
  if ((input.adMinGap as number) > (input.adMaxGap as number)) {
    return { ok: false, field: "adMaxGap", error: "Üst sınır alt sınırdan küçük olamaz" };
  }
  // Kapalıyken metin boş bırakılabilir; açılırken şart — yoksa yayın anında
  // `prepareAdForPublish` metinsiz reklamı reddeder ve reklam hiç çıkmaz.
  const caption = validateAdCaption(input.adCaption, { required: input.adsEnabled });
  if (!caption.ok) return { ok: false, field: "adCaption", error: caption.error };

  return {
    ok: true,
    value: {
      adsEnabled: input.adsEnabled,
      adSlot,
      adMinGap: input.adMinGap as number,
      adMaxGap: input.adMaxGap as number,
      adCaption: caption.caption || null,
    },
  };
}

export type AdUploadFileInput = { size: number; name?: string };

/**
 * Reklam yükleme başlatma: `[{ contentType, size, name? }]`. Tip ve boyut
 * burada istemcinin beyanı; gerçek kontrol `complete`te HEAD + JPEG başlığıyla.
 */
export function validateAdUploadFiles(
  body: unknown
): { ok: true; files: AdUploadFileInput[] } | ({ ok: false } & FieldError) {
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, field: "files", error: "En az bir görsel seç" };
  }
  if (files.length > MAX_FILES_PER_UPLOAD) {
    return {
      ok: false,
      field: "files",
      error: `Tek seferde en fazla ${MAX_FILES_PER_UPLOAD} görsel yüklenebilir`,
    };
  }
  const out: AdUploadFileInput[] = [];
  for (const file of files) {
    const { contentType, size, name } = (file ?? {}) as Record<string, unknown>;
    if (contentType !== AD_CONTENT_TYPE) {
      return { ok: false, field: "files", error: "Reklam görseli JPEG olmalı" };
    }
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_AD_BYTES) {
      return {
        ok: false,
        field: "files",
        error: `Görsel en fazla ${MAX_AD_BYTES / (1024 * 1024)} MB olabilir`,
      };
    }
    const source = sourceName(name);
    out.push({ size, ...(source ? { name: source } : {}) });
  }
  return { ok: true, files: out };
}

// ─── V13c — YouTube başlığı ──────────────────────────────────────────────────

/** YouTube'un başlık sınırı; caption üretimindeki kuralla aynı. */
export const PORTAL_YOUTUBE_TITLE_MAX = 100;

/**
 * Elle girilen YouTube başlığı. Boş metin `null` (= caption'dan türet). `<`
 * ve `>` YouTube'da reddediliyor (`invalidTitle`); yükleme anında kalıcı
 * hataya düşmesin diye burada.
 */
export function validateYoutubeTitle(
  value: unknown
): { ok: true; value: string | null } | ({ ok: false } & FieldError) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, field: "youtubeTitle", error: "Başlık metin olmalı" };
  }
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) return { ok: true, value: null };
  if (title.length > PORTAL_YOUTUBE_TITLE_MAX) {
    return {
      ok: false,
      field: "youtubeTitle",
      error: `Başlık en fazla ${PORTAL_YOUTUBE_TITLE_MAX} karakter olabilir`,
    };
  }
  if (/[<>]/.test(title)) {
    return { ok: false, field: "youtubeTitle", error: "Başlıkta < ve > kullanılamaz" };
  }
  return { ok: true, value: title };
}
