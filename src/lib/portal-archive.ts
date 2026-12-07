import type { PublicationStatus } from "@prisma/client";
import { slotDayLabel } from "@/lib/portal-format";
import { ARCHIVE_PLATFORMS } from "@/lib/retention-rules";

/**
 * V13c — portalın Arşiv sekmesi: saf sayaçlar ve satır metinleri (kanvas
 * "V13-Arsiv"). Sayfa ve test aynı hesabı kullansın diye ayrı dosyada.
 */

type ArchivePlatform = (typeof ARCHIVE_PLATFORMS)[number];
type Publication = { platform: string; status: PublicationStatus; publishedAt: Date | null };

/** Platformda işi bitmiş sayılan yayın: çıktı ya da platform kalıcı reddetti. */
const DONE: PublicationStatus[] = ["published", "failed_permanent"];

export type ArchiveCounts = { total: number } & Record<ArchivePlatform, number>;

/** "150 videonun 38'i YouTube'da": her platformda işi bitmiş arşiv videosu sayısı. */
export function archiveCounts(videos: { publications: Publication[] }[]): ArchiveCounts {
  const counts: ArchiveCounts = { total: videos.length, youtube: 0, tiktok: 0 };
  for (const video of videos) {
    for (const platform of ARCHIVE_PLATFORMS) {
      if (video.publications.some((p) => p.platform === platform && DONE.includes(p.status))) {
        counts[platform] += 1;
      }
    }
  }
  return counts;
}

/**
 * Kartta platformun kısa durumu: "5 Ara", "bugün", "yükleniyor",
 * "bekliyor"… Uzun açıklama video detayında (`publicationLabel`); listede
 * tek kelimelik durum yeter — kanvas kalabalık olmasın diye bu kadar.
 */
export function archivePlatformState(
  publications: Publication[],
  platform: ArchivePlatform,
  timezone: string,
  now: Date
): string {
  const own = publications.find((p) => p.platform === platform);
  if (!own) return "bekliyor";
  switch (own.status) {
    case "claimed":
    case "uploading":
      return "yükleniyor";
    case "published":
      return own.publishedAt ? slotDayLabel(own.publishedAt, timezone, now).toLocaleLowerCase("tr") : "yayınlandı";
    case "failed":
      return "yeniden denenecek";
    case "failed_permanent":
      return "kabul etmedi";
  }
}

/** Hiçbir platforma gitmemiş arşiv videosu: yanlış yüklendiyse silinebilir. */
export function archiveDeletable(video: { status: string; publications: unknown[] }): boolean {
  return video.publications.length === 0 && video.status !== "draft";
}
