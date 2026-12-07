import { sendAlert } from "@/lib/alerts";
import { db } from "@/lib/db";
import { DELETABLE_OUTSIDE, deleteOutsideVideo } from "@/lib/client-scoped-db";
import { verticalKey } from "@/lib/video-vertical";
import { deleteOwnedObjects } from "@/lib/r2-cleanup";
import { r2Configured } from "@/lib/storage-r2";
import { OUTSIDE_TTL_MS, PUBLISHED_VIDEO_TTL_MS, fileReleaseAt } from "@/lib/retention-rules";
import type { WakeKind } from "@/lib/queue-wake";

/**
 * Video kuyruğu (V9) — R2 depolama temizliği. İki iş:
 *
 *   • Yayınlanan video yayından 2 gün sonra "arşivlenir": mp4 ve ilk kare
 *     DIŞINDAKİ kareler R2'den silinir, satır kalır (geçmiş ve mükerrer yayın
 *     koruması ona bakıyor). İlk kare kapak olarak geçmiş listesinde görünmeye
 *     devam eder. V13'ten beri "yayınlandı" = müşterinin beklenen bütün
 *     platformlarında; birinde çıkıp ötekileri bekleyen video en geç 7 gün
 *     durur, arşiv videosu iki platformu da bekler (`fileReleaseAt`).
 *   • Kuyruk dışı video (reddedilen ya da çıkarılan) `outsideAt`ten 3 gün
 *     sonra tamamen silinir: satır + tüm nesneler, portalın "Sil" düğmesiyle
 *     aynı yoldan (`deleteOutsideVideo`).
 *
 * Neden: R2'nin ücretsiz katmanı 10 GB; video ~50 MB. Temizliksiz bucket
 * birkaç ayda dolar (K30).
 *
 * Sıra her zaman DB önce, R2 sonra: R2 hatası en kötü öksüz nesne bırakır
 * (`scripts/r2-denetim.mjs` yakalar); tersi, portalda kırık bir video bırakırdı.
 *
 * Kuyruk tick'inin her slot uyandırmasından, günde bir `pending-reminders`
 * cron'undan çağrılır (ikincisi emniyet ağı). İki koşu çakışsa da her adım koşullu
 * yazım olduğu için iş bir kez yapılır. ASLA throw etmez (`sendAlert` deseni):
 * temizliğin patlaması yayını ya da hatırlatmaları düşürmemeli.
 *
 * `getClientScopedDb` BİLEREK yok: işin oturumu yok, iş müşteriler üstü;
 * dışarıya veri çıkmıyor. Her sorgu `source: portal` koşullu.
 */

/**
 * Koşu başına üst sınır (iş başına). Tick'in 60 sn tavanı var ve temizlik
 * yayından sonra koşuyor; kalanlar bir sonraki koşuya kalır.
 */
const RUN_LIMIT = 20;
/** Saklama kararı için bir koşuda taranan aday sayısı (bkz. `archivePublished`). */
const SCAN_LIMIT = 200;

const DONE = { in: ["published" as const, "duplicate" as const] };

export type MediaRetentionStats = {
  archived: number;
  purged: number;
  failed: number;
  skipped?: "r2_not_configured";
  error?: true;
};

/**
 * Tick bu uyandırmada temizlik yapsın mı (V11). Eskiden "saatin ilk 5
 * dakikası"ydı — tick her 5 dakikada geldiği için saatte bir koşu demekti.
 * Artık tick yalnızca slot saatinde (ve takip için) geliyor: her slot
 * uyandırması temizlik yapar, Instagram'ı yoklayan kısa takipler yapmaz —
 * onlar 2 dakikada bir gelebiliyor ve aynı işi tekrar tekrar koşturmanın
 * kazancı yok. Günlük cron emniyet ağı olarak kalıyor; portal sayacı zaten
 * kurala bakıyor (`retention-rules.ts`), temizliğin saatine değil.
 */
export function retentionDue(kind: WakeKind): boolean {
  return kind !== "follow";
}

export async function runMediaRetention(now: Date = new Date()): Promise<MediaRetentionStats> {
  const stats: MediaRetentionStats = { archived: 0, purged: 0, failed: 0 };
  try {
    // R2 yoksa hiçbir şey silinmez: satırdan anahtarı düşürüp nesneyi
    // bırakmak, env geçici olarak eksikken R2'de sahipsiz çöp üretirdi.
    if (!r2Configured()) return { ...stats, skipped: "r2_not_configured" };
    await archivePublished(now, stats);
    await purgeOutside(now, stats);
    if (stats.failed > 0) {
      await sendAlert("cron:media-retention:failed", "Video depolama temizliğinde hata", {
        archived: stats.archived,
        purged: stats.purged,
        failed: stats.failed,
      });
    }
    return stats;
  } catch (error) {
    console.error("[media-retention] çöktü:", error);
    await sendAlert("cron:media-retention:crash", "Video depolama temizliği çöktü", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ...stats, error: true };
  }
}

async function archivePublished(now: Date, stats: MediaRetentionStats): Promise<void> {
  // Kaba ön süzgeç: en kısa süre (K30, 2 gün) dolmamışsa hiçbir kural silmez.
  // Kesin karar `fileReleaseAt`te — V13'te bir video bir platformda çıkıp
  // diğerlerini 7 güne kadar bekleyebiliyor.
  const cutoff = new Date(now.getTime() - PUBLISHED_VIDEO_TTL_MS);
  const rows = await db.post.findMany({
    where: {
      source: "portal",
      videoKey: { not: null },
      OR: [
        // `duplicate`te `publishedAt` boş kalabiliyor; son değişiklik yedek
        // (ekrandaki sayaç `portal-media.ts > toCard` aynı `fileReleaseAt`i kullanıyor).
        { publishStatus: DONE, OR: [{ publishedAt: { lt: cutoff } }, { publishedAt: null, updatedAt: { lt: cutoff } }] },
        {
          publications: {
            some: { status: { in: ["published", "failed_permanent"] }, updatedAt: { lt: cutoff } },
          },
        },
      ],
    },
    orderBy: { updatedAt: "asc" },
    // Karar JS'te: 7 günü bekleyen satırlar ilk sıraları tutup silinmesi gereken
    // videoları her koşuda dışarıda bırakmasın diye pencere geniş.
    take: SCAN_LIMIT,
    select: {
      id: true,
      clientId: true,
      videoKey: true,
      frameKeys: true,
      isArchive: true,
      publishStatus: true,
      publishedAt: true,
      updatedAt: true,
      publications: { select: { platform: true, status: true, publishedAt: true, updatedAt: true } },
    },
  });
  if (rows.length === 0) return;

  const active = await activeOtherPlatforms([...new Set(rows.map((row) => row.clientId))]);
  let done = 0;
  for (const row of rows) {
    if (done >= RUN_LIMIT) break;
    const igDone = row.publishStatus === "published" || row.publishStatus === "duplicate";
    const releaseAt = fileReleaseAt({
      isArchive: row.isArchive,
      instagramDoneAt: igDone ? (row.publishedAt ?? row.updatedAt) : null,
      publications: row.publications,
      activeOthers: active.get(row.clientId) ?? [],
    });
    if (!releaseAt || releaseAt > now) continue;
    try {
      // Koşul okunan anahtar: arada başka bir koşu arşivlediyse sayaç 0 ve
      // nesneler ikinci kez silinmeye çalışılmaz. V13: yükleme sürerken
      // (Instagram ya da YouTube/TikTok dosyayı çekiyorken) silinmez.
      const updated = await db.post.updateMany({
        where: {
          id: row.id,
          source: "portal",
          videoKey: row.videoKey,
          publishStatus: { not: "publishing" },
          publications: { none: { status: { in: ["claimed", "uploading"] } } },
        },
        data: { videoKey: null, frameKeys: row.frameKeys.slice(0, 1) },
      });
      if (updated.count !== 1) continue;
      done += 1;
      const removed = await deleteOwnedObjects(
        row.clientId,
        // YouTube için 9:16'ya çevrilmiş kopya da (yoksa silme sessizce geçer).
        [row.videoKey!, verticalKey(row.videoKey!), ...row.frameKeys.slice(1)],
        "media-retention"
      );
      stats.archived += 1;
      if (removed.failed > 0) stats.failed += 1;
    } catch (error) {
      stats.failed += 1;
      console.error(`[media-retention] arşivlenemedi (post=${row.id}):`, (error as Error).message);
    }
  }
}

/**
 * Müşteri başına bağlı ve açık YouTube/TikTok platformları — saklama kuralı
 * "beklenen her platform tamam mı" diye soruyor; bağlı olmayan platform
 * beklenmez.
 */
async function activeOtherPlatforms(clientIds: string[]): Promise<Map<string, ("youtube" | "tiktok")[]>> {
  const [channels, schedules] = await Promise.all([
    db.clientChannel.findMany({
      where: { clientId: { in: clientIds }, status: "connected" },
      select: { clientId: true, platform: true },
    }),
    db.platformSchedule.findMany({
      where: { clientId: { in: clientIds }, enabled: true },
      select: { clientId: true, platform: true },
    }),
  ]);
  const enabled = new Set(schedules.map((s) => `${s.clientId}:${s.platform}`));
  const out = new Map<string, ("youtube" | "tiktok")[]>();
  for (const channel of channels) {
    if (channel.platform === "instagram") continue;
    if (!enabled.has(`${channel.clientId}:${channel.platform}`)) continue;
    out.set(channel.clientId, [...(out.get(channel.clientId) ?? []), channel.platform]);
  }
  return out;
}

async function purgeOutside(now: Date, stats: MediaRetentionStats): Promise<void> {
  const cutoff = new Date(now.getTime() - OUTSIDE_TTL_MS);
  const expired = { outsideAt: { lt: cutoff } };
  const rows = await db.post.findMany({
    where: {
      source: "portal",
      ...DELETABLE_OUTSIDE,
      ...expired,
    },
    orderBy: { outsideAt: "asc" },
    take: RUN_LIMIT,
    select: { id: true, clientId: true },
  });

  for (const row of rows) {
    try {
      // "Süresi dolmuş" koşulu silmenin kendisinde de var: müşteri video
      // geri alıp yeniden çıkardıysa `outsideAt` tazelenmiştir, silinmez.
      const keys = await deleteOutsideVideo(row.id, row.clientId, expired);
      if (!keys) continue;
      const removed = await deleteOwnedObjects(
        row.clientId,
        [keys.videoKey, ...keys.frameKeys],
        "media-retention"
      );
      stats.purged += 1;
      if (removed.failed > 0) stats.failed += 1;
    } catch (error) {
      stats.failed += 1;
      console.error(`[media-retention] silinemedi (post=${row.id}):`, (error as Error).message);
    }
  }
}
