import { keyBelongsToClient, r2Configured, signDisplayUrl } from "@/lib/storage-r2";
import type { PortalVideo } from "@/lib/client-scoped-db";
import { fileReleaseAt, outsideDeletesAt } from "@/lib/retention-rules";

/**
 * Video kuyruğu (V3) — portal yanıtlarına giden imzalı GET URL'leri.
 *
 * İmza YALNIZCA kapsamlı sorgudan (`getClientScopedDb`) dönmüş bir post için
 * ve anahtar o müşterinin önekindeyse üretilir (K5): anahtar DB'den gelse
 * bile `keyBelongsToClient` son kapı — bozuk/elle yazılmış bir satır başka
 * müşterinin nesnesine imza aldırmasın.
 *
 * Adresler `signDisplayUrl` ile: bir saatlik pencere içinde aynı kalır, yanıt
 * önbellek başlığı taşır — kuyruk her açılışta kapakları yeniden indirmez.
 *
 * R2 yapılandırılmamışsa URL'ler `null` döner; liste yine çizilir (kapak
 * yerine boş kutu). Sayfa düşmez, yükleme route'u zaten açık hata veriyor.
 */

async function signIfOwned(key: string | null | undefined, clientId: string): Promise<string | null> {
  if (!key || !keyBelongsToClient(key, clientId) || !r2Configured()) return null;
  try {
    return await signDisplayUrl(key);
  } catch (error) {
    console.error("[portal-media] imzalı URL üretilemedi", (error as Error).message);
    return null;
  }
}

/**
 * Kart görünümü: kapak karesi (ilk kare) + ham anahtarlar DIŞARI ÇIKMAZ.
 * V9 saklama alanları (`retention-rules.ts`):
 *   • `deletesAt` — kuyruk dışı videonun kendiliğinden silineceği an,
 *   • `videoKeptUntil` — yayınlanan videonun dosyası hâlâ duruyorsa kaldırılacağı an,
 *   • `videoArchived` — yayınlanan videonun dosyası kaldırıldı, yalnızca kapak var.
 */
export type PortalVideoCard = Omit<PortalVideo, "videoKey" | "frameKeys"> & {
  coverUrl: string | null;
  deletesAt: Date | null;
  videoKeptUntil: Date | null;
  videoArchived: boolean;
};

export async function toCard(
  video: PortalVideo,
  clientId: string,
  /** Müşterinin bağlı ve çalışan YouTube/TikTok'u (`platforms.activeOthers`). */
  activeOthers: ("youtube" | "tiktok")[] = []
): Promise<PortalVideoCard> {
  const { videoKey, frameKeys, ...rest } = video;
  const igDone = video.publishStatus === "published" || video.publishStatus === "duplicate";
  // V13c: "yayınlandı" artık Instagram'la sınırlı değil — YouTube'a giden
  // taze video da Geçmiş'te ve sayacı aynı saf kuraldan (`fileReleaseAt`,
  // temizlik işi de onu kullanıyor) hesaplanıyor.
  const published = igDone || video.publications.some((p) => p.status === "published");
  const releaseAt =
    published && videoKey
      ? fileReleaseAt({
          isArchive: video.isArchive,
          instagramDoneAt: igDone ? (video.publishedAt ?? video.updatedAt) : null,
          publications: video.publications,
          activeOthers,
        })
      : null;
  return {
    ...rest,
    coverUrl: await signIfOwned(frameKeys[0], clientId),
    deletesAt: published ? null : outsideDeletesAt(video.outsideAt),
    videoKeptUntil: releaseAt,
    videoArchived: published && !videoKey,
  };
}

export type PortalVideoDetail = PortalVideoCard & {
  videoUrl: string | null;
  frameUrls: string[];
};

export async function toDetail(
  video: PortalVideo,
  clientId: string,
  activeOthers: ("youtube" | "tiktok")[] = []
): Promise<PortalVideoDetail> {
  const [card, videoUrl, frameUrls] = await Promise.all([
    toCard(video, clientId, activeOthers),
    signIfOwned(video.videoKey, clientId),
    Promise.all(video.frameKeys.map((key) => signIfOwned(key, clientId))),
  ]);
  return {
    ...card,
    videoUrl,
    frameUrls: frameUrls.filter((url): url is string => url !== null),
  };
}
