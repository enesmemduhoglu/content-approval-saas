import type {
  CaptionStatus,
  Platform,
  PostStatus,
  PublicationStatus,
  PublishStatus,
} from "@prisma/client";
import { slotInstants, type QueueSettings } from "@/lib/queue";
import { dayKey } from "@/lib/retention-rules";

/**
 * V13 (K37) — bir platformun slotuna HANGİ videonun gideceği. SAF: DB'ye ve
 * ağa dokunmaz (`queue.ts` deseni); tick adayları yükler, kilidi tutar, bu
 * fonksiyon yalnızca karar verir.
 *
 * Kullanıcı kararları (docs/video-kuyrugu/V13-coklu-platform.md §2–§3):
 *   • Aynı gün aynı video iki platformda çıkmaz — gün müşterinin saat
 *     diliminde TAKVİM günü, 24 saat değil.
 *   • Öncelik: arşiv (yalnız YouTube/TikTok) → taze → tekrar → boş slot.
 *   • Instagram'ın önümüzdeki 3 gününe yetecek taze video YouTube/TikTok'a
 *     kapalı (rezerv): onlar günde 4–5 video atınca Instagram aç kalmasın.
 *
 * Instagram dalı bugünkü `pickNext`in kuralını BİREBİR korur (caption hazır,
 * `idle`, `pending|approved`, kuyruk sırası): başka platform bağlı değilken
 * davranış değişmemeli. Ek olarak, başka platformda yayınlanmış ama
 * Instagram'a hiç gitmemiş videoyu "tekrar" adımında alabilir.
 */

/** YouTube/TikTok yayınının seçicinin baktığı dilimi. */
export type PickPublication = {
  platform: Platform;
  status: PublicationStatus;
  slotAt: Date;
  publishedAt: Date | null;
  attempts: number;
};

export type PickCandidate = {
  id: string;
  isArchive: boolean;
  queuePosition: number | null;
  archivePosition: number | null;
  createdAt: Date;
  captionStatus: CaptionStatus | null;
  status: PostStatus;
  /** Instagram tarafı — `Post.publishStatus`. */
  publishStatus: PublishStatus;
  /** Instagram'ın bu postu sahiplendiği slot (`claimPostForSlot`). */
  slotAt: Date | null;
  /** Instagram'da yayın anı. */
  publishedAt: Date | null;
  /** R2'de dosyası duruyor mu — saklama süresi dolmuş video tekrar adayı olamaz. */
  hasFile: boolean;
  publications: PickPublication[];
};

export type PickContext = {
  slotAt: Date;
  timezone: string;
  /** Instagram'a ayrılan taze video sayısı (bkz. `instagramReserve`). Instagram'ın kendisi için 0. */
  reserve: number;
};

export type PickStep = "archive" | "fresh" | "repeat";
export type PickResult<T extends PickCandidate> = { post: T; step: PickStep };

/** Geçici hatadan sonra en fazla bu kadar deneme; sonrası kalıcı sayılır. */
export const MAX_PUBLICATION_ATTEMPTS = 3;

/** Instagram'ın taze videolarını kaç takvim günü için ayırdığımız (kullanıcı kararı). */
export const INSTAGRAM_RESERVE_DAYS = 3;

const IG_DONE: PublishStatus[] = ["published", "duplicate"];
/** Instagram'ın bu videoyu "o güne aldığını" gösteren durumlar (yolda ya da çıktı). */
const IG_TAKEN: PublishStatus[] = ["publishing", "published", "duplicate"];
/** YouTube/TikTok'ta "yolda ya da çıktı" — taze sayılmaz, aynı gün kuralına girer. */
const PUB_TAKEN: PublicationStatus[] = ["claimed", "uploading", "published"];

function igPublished(post: PickCandidate): boolean {
  return IG_DONE.includes(post.publishStatus);
}

/** Hiçbir platformda yayınlanmamış ve yolda değil. */
export function isFresh(post: PickCandidate): boolean {
  if (post.publishStatus !== "idle") return false;
  return !post.publications.some((p) => PUB_TAKEN.includes(p.status));
}

/** İlk yayın anı (herhangi bir platform); hiç yayınlanmadıysa null. */
export function firstPublishedAt(post: PickCandidate): Date | null {
  const times: number[] = [];
  // `duplicate`te `publishedAt` boş kalabiliyor: en eski sayılır, tekrar
  // sırasında öne geçer — bu video zaten canlıda, beklemesinin anlamı yok.
  if (igPublished(post)) times.push(post.publishedAt?.getTime() ?? 0);
  for (const p of post.publications) {
    if (p.status === "published") times.push((p.publishedAt ?? p.slotAt).getTime());
  }
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/** Videonun BAŞKA bir platformda çıktığı ya da o güne ayrıldığı takvim günleri. */
function otherPlatformDays(post: PickCandidate, platform: Platform, timezone: string): Set<string> {
  const days = new Set<string>();
  if (platform !== "instagram") {
    if (post.publishedAt && IG_DONE.includes(post.publishStatus)) {
      days.add(dayKey(post.publishedAt, timezone));
    }
    if (post.slotAt && IG_TAKEN.includes(post.publishStatus)) {
      days.add(dayKey(post.slotAt, timezone));
    }
  }
  for (const p of post.publications) {
    if (p.platform === platform || !PUB_TAKEN.includes(p.status)) continue;
    days.add(dayKey(p.slotAt, timezone));
    if (p.publishedAt) days.add(dayKey(p.publishedAt, timezone));
  }
  return days;
}

/** Bu platformda yeniden denenebilir mi (hiç yoksa ya da geçici hata). */
function openOnPlatform(post: PickCandidate, platform: Platform): boolean {
  if (platform === "instagram") return post.publishStatus === "idle";
  const own = post.publications.find((p) => p.platform === platform);
  if (!own) return true;
  return own.status === "failed" && own.attempts < MAX_PUBLICATION_ATTEMPTS;
}

/** Instagram'ın bugünkü `isEligible` kuralı — değiştirme, `queue.ts` ile aynı. */
function instagramEligible(post: PickCandidate): boolean {
  if (post.isArchive || post.queuePosition === null) return false;
  if (post.captionStatus !== "ready") return false;
  if (post.publishStatus !== "idle") return false;
  return post.status === "pending" || post.status === "approved";
}

/** YouTube/TikTok için videonun kendisi uygun mu (platformdan bağımsız kısım). */
function otherEligible(post: PickCandidate): boolean {
  if (post.captionStatus !== "ready" || !post.hasFile) return false;
  // Kuyruktan çıkarılan (kuyruk dışı) video kullanıcının "yayınlama" kararı.
  if (!post.isArchive && post.queuePosition === null) return false;
  if (post.status !== "pending" && post.status !== "approved") return false;
  // Instagram'da yolda ya da hata rozetiyle bekleyen videoya dokunulmaz;
  // `idle` (henüz sırası gelmedi) ve çıkmış olanlar serbest.
  return post.publishStatus === "idle" || IG_DONE.includes(post.publishStatus);
}

const byQueue = (a: PickCandidate, b: PickCandidate) =>
  (a.queuePosition ?? 0) - (b.queuePosition ?? 0) || a.id.localeCompare(b.id);

const byArchive = (a: PickCandidate, b: PickCandidate) =>
  (a.archivePosition ?? Number.POSITIVE_INFINITY) - (b.archivePosition ?? Number.POSITIVE_INFINITY) ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

const byFirstPublish = (a: PickCandidate, b: PickCandidate) =>
  (firstPublishedAt(a)?.getTime() ?? 0) - (firstPublishedAt(b)?.getTime() ?? 0) ||
  a.id.localeCompare(b.id);

/**
 * Instagram'ın taze havuzu, kuyruk sırasıyla. Rezerv bunun BAŞINDAN ayrılır:
 * Instagram sıradakini alacağı için YouTube/TikTok ilk `reserve` videodan
 * sonrakine bakar — kuyruk ekranındaki "IG rezervi" etiketleri de bu sıra.
 */
export function instagramFreshPool<T extends PickCandidate>(candidates: T[]): T[] {
  return candidates.filter((p) => instagramEligible(p) && isFresh(p)).sort(byQueue);
}

export function pickForPlatform<T extends PickCandidate>(
  platform: Platform,
  candidates: T[],
  ctx: PickContext
): PickResult<T> | null {
  const today = dayKey(ctx.slotAt, ctx.timezone);
  const sameDayFree = (post: T) => !otherPlatformDays(post, platform, ctx.timezone).has(today);

  if (platform === "instagram") {
    const fresh = instagramFreshPool(candidates).find(sameDayFree);
    if (fresh) return { post: fresh, step: "fresh" };
    // Tekrar: başka platformda çıkmış, Instagram'a hiç gitmemiş. Arşiv
    // hiçbir zaman (zaten Instagram'da); kuyruk dışı da değil.
    const repeat = candidates
      .filter(
        (p) =>
          instagramEligible(p) &&
          p.hasFile &&
          !isFresh(p) &&
          firstPublishedAt(p) !== null &&
          sameDayFree(p)
      )
      .sort(byFirstPublish)[0];
    return repeat ? { post: repeat, step: "repeat" } : null;
  }

  const usable = candidates.filter((p) => otherEligible(p) && openOnPlatform(p, platform));

  const archive = usable.filter((p) => p.isArchive && sameDayFree(p)).sort(byArchive)[0];
  if (archive) return { post: archive, step: "archive" };

  const reserved = new Set(
    instagramFreshPool(candidates)
      .slice(0, Math.max(0, ctx.reserve))
      .map((p) => p.id)
  );
  const fresh = usable
    .filter((p) => !p.isArchive && isFresh(p) && !reserved.has(p.id) && sameDayFree(p))
    .sort(byQueue)[0];
  if (fresh) return { post: fresh, step: "fresh" };

  const repeat = usable
    .filter((p) => !p.isArchive && !isFresh(p) && firstPublishedAt(p) !== null && sameDayFree(p))
    .sort(byFirstPublish)[0];
  return repeat ? { post: repeat, step: "repeat" } : null;
}

// ─── Instagram rezervi ─────────────────────────────────────────────────────

/** "YYYY-MM-DD" + n takvim günü (saat dilimi zaten anahtarda çözülmüş). */
function addDaysToKey(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * YouTube/TikTok slotu `slotAt`te seçim yaparken Instagram için kaç taze
 * video ayrılır: slotun takvim gününden başlayan `INSTAGRAM_RESERVE_DAYS`
 * gün içinde, `slotAt`ten itibaren kalan Instagram slotlarının sayısı.
 * Sabit 6 değil: Instagram'ın gün/saat ayarı değişince rezerv de değişir.
 * Instagram yayın yapmıyorsa (duraklatılmış ya da bağlı değil) 0 — kimse
 * almayacak videoyu bekletmek arşivi gereksiz yavaşlatırdı.
 */
export function instagramReserve(
  settings: Pick<QueueSettings, "slots" | "timezone" | "days">,
  slotAt: Date,
  instagramActive: boolean
): number {
  if (!instagramActive) return 0;
  const firstDay = dayKey(slotAt, settings.timezone);
  const lastDay = addDaysToKey(firstDay, INSTAGRAM_RESERVE_DAYS - 1);
  // Bir gün fazlası taranır: yerel gün sınırı UTC'ye göre kayık olabilir.
  const to = new Date(slotAt.getTime() + (INSTAGRAM_RESERVE_DAYS + 1) * 24 * 60 * 60 * 1000);
  return slotInstants(settings, { from: slotAt, to }).filter(
    (at) => dayKey(at, settings.timezone) <= lastDay
  ).length;
}
