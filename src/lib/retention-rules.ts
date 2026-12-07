/**
 * Video kuyruğu (V9) — R2 saklama süreleri, saf kurallar. Temizlik işi
 * (`media-retention.ts`) ve portalın "X gün sonra silinecek" metinleri aynı
 * sabitleri buradan okur: ekranda yazan süre ile silinme anı ayrışamasın.
 *
 * R2'nin ücretsiz katmanı 10 GB; video ~50 MB, günde bir video temizliksiz
 * birkaç ayda doldurur. Kararlar (K30): yayınlanan videonun kendisi 2 gün
 * sonra silinir (Instagram'da kopyası var), ilk kare kapak olarak kalır;
 * kuyruk dışı (reddedilen ya da çıkarılan) video 3 gün sonra tamamen gider.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Yayından bu kadar sonra mp4 ve kapak dışındaki kareler silinir. */
export const PUBLISHED_VIDEO_TTL_MS = 2 * DAY_MS;
/** Kuyruk dışına çıktıktan bu kadar sonra video (satırı ve dosyaları) silinir. */
export const OUTSIDE_TTL_MS = 3 * DAY_MS;

/** Kuyruk dışı videonun silineceği an; kuyruk dışında değilse `null`. */
export function outsideDeletesAt(outsideAt: Date | null): Date | null {
  return outsideAt ? new Date(outsideAt.getTime() + OUTSIDE_TTL_MS) : null;
}

/**
 * Yayınlanan videonun dosyasının kaldırılacağı an. `publishedAt` boşsa (ör.
 * `duplicate`) son değişiklik: temizlik sorgusu da aynı yedeği kullanıyor.
 */
export function videoArchivesAt(publishedAt: Date | null, updatedAt: Date): Date {
  return new Date((publishedAt ?? updatedAt).getTime() + PUBLISHED_VIDEO_TTL_MS);
}

/** Takvim günü, verilen saat diliminde: "2026-09-25" (en-CA biçimi YYYY-MM-DD). */
export function dayKey(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/**
 * `now`'dan `at`e kaç TAKVİM günü var (müşterinin saat diliminde); geçmişse 0.
 * 24 saatlik dilimler yerine takvim günü: Pazartesi 23:00'te reddedilen
 * videonun Perşembe 23:00'teki silinmesi Salı sabahı "2 gün sonra" okunmalı,
 * "3 gün sonra" değil — kullanıcı günleri sayıyor, saatleri değil.
 */
export function calendarDaysUntil(at: Date, now: Date, timezone: string): number {
  const diff = Math.round(
    (Date.parse(`${dayKey(at, timezone)}T00:00:00Z`) - Date.parse(`${dayKey(now, timezone)}T00:00:00Z`)) /
      DAY_MS
  );
  return Math.max(0, diff);
}

/** Kuyruk dışı kartın sayacı: "3 gün sonra silinecek" / "Yarın silinecek" / "Bugün silinecek". */
export function deletionLabel(days: number): string {
  if (days <= 0) return "Bugün silinecek";
  if (days === 1) return "Yarın silinecek";
  return `${days} gün sonra silinecek`;
}

/** Geçmiş kartının notu: videosu hâlâ duran yayında "Video 2 gün daha burada". */
export function videoStaysLabel(days: number): string {
  if (days <= 0) return "Video bugün kaldırılacak";
  return `Video ${days} gün daha burada`;
}

// ─── V13 — çok platform (K37) ─────────────────────────────────────────────

/**
 * GÜVENLİK SÜRESİ: bağlı her platforma gitmemiş videonun dosyası ilk
 * yayından en geç bu kadar sonra silinir. Normal yol bu değil — 2026-12-07
 * kararıyla her video her platforma gidiyor ve dosya sonuncusundan 2 gün
 * sonra kalkıyor; YouTube'un Instagram'dan gelen videoları önce alması
 * bekleme kuyruğunu günler mertebesinde tutuyor. Bu süre yalnızca takılan
 * video (ör. geçici hatayla deneme hakkı biten) R2'yi sonsuza kadar
 * tutmasın diye. İlk sürümde 7 gündü ve "tekrar adaylığı" anlamına
 * geliyordu; yeni kuralda 7 gün, YouTube'un geride kaldığı bir haftada
 * videoyu oraya gitmeden siliyordu.
 */
export const REPEAT_VIDEO_TTL_MS = 30 * DAY_MS;

export type ReleaseInput = {
  isArchive: boolean;
  /** Instagram'da yayın anı (`published`/`duplicate`); çıkmadıysa null. */
  instagramDoneAt: Date | null;
  publications: {
    platform: "instagram" | "youtube" | "tiktok";
    status: "claimed" | "uploading" | "published" | "failed" | "failed_permanent";
    publishedAt: Date | null;
    updatedAt: Date;
  }[];
  /** Müşterinin bağlı ve açık YouTube/TikTok platformları. */
  activeOthers: ("youtube" | "tiktok")[];
};

/**
 * Videonun dosyasının (mp4 + kapak dışı kareler) silinebileceği an; hiç
 * silinmeyecekse `null`.
 *
 *   • Beklenen her platform tamam (yayınlandı ya da kalıcı reddedildi) →
 *     sonuncusundan `PUBLISHED_VIDEO_TTL_MS` (2 gün, K30) sonra. Yalnız
 *     Instagram'ı olan müşteride bu bugünkü kuralın ta kendisi.
 *   • Değilse, arşiv dışı video ilk yayından `REPEAT_VIDEO_TTL_MS` (30 gün,
 *     güvenlik süresi) sonra.
 *   • Beklenen platformlar = Instagram + bağlı ve takvimi çalışan YouTube/
 *     TikTok. TikTok bağlı değilken yeni video onu BEKLEMEZ (2026-12-07,
 *     geçici: TikTok çalışınca bağlı sayılacağı için kendiliğinden beklenir).
 *   • Arşiv videosu 7 gün sayacından MUAF — tek amacı iki platforma da
 *     gitmek. Bağlı olsun olmasın YouTube VE TikTok'u bekler (2026-12-07
 *     kullanıcı kararı): TikTok henüz bağlı değilken YouTube'dan sonra
 *     silinseydi, müşteri telefondan sildiği eski video TikTok'a hiç
 *     gidemezdi. Bedeli alan: arşiv TikTok gelene kadar R2'de birikir ve
 *     yeni arşiv yüklemesini kapasite durdurur.
 *
 * TikTok taslağa teslim edildiyse "yayınlandı" sayılır: baytlar TikTok'ta.
 */
/** Arşiv videosunun gitmesi gereken platformlar — bağlantıdan bağımsız. */
export const ARCHIVE_PLATFORMS: ("youtube" | "tiktok")[] = ["youtube", "tiktok"];

export function fileReleaseAt(input: ReleaseInput): Date | null {
  const done = new Map<string, number>();
  if (input.instagramDoneAt && !input.isArchive) {
    done.set("instagram", input.instagramDoneAt.getTime());
  }
  let firstPublished: number | null = input.instagramDoneAt?.getTime() ?? null;
  for (const p of input.publications) {
    if (p.platform === "instagram") continue;
    if (p.status === "published") {
      const t = (p.publishedAt ?? p.updatedAt).getTime();
      done.set(p.platform, t);
      firstPublished = firstPublished === null ? t : Math.min(firstPublished, t);
    } else if (p.status === "failed_permanent") {
      done.set(p.platform, p.updatedAt.getTime());
    }
  }

  const required: string[] = input.isArchive ? ARCHIVE_PLATFORMS : ["instagram", ...input.activeOthers];
  if (required.length > 0 && required.every((platform) => done.has(platform))) {
    const last = Math.max(...required.map((platform) => done.get(platform)!));
    return new Date(last + PUBLISHED_VIDEO_TTL_MS);
  }
  if (input.isArchive || firstPublished === null) return null;
  return new Date(firstPublished + REPEAT_VIDEO_TTL_MS);
}
