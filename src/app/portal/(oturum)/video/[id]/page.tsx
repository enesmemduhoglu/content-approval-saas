import Link from "next/link";
import { notFound } from "next/navigation";
import { getClientScopedDb, isCaptionStuck } from "@/lib/client-scoped-db";
import { toDetail } from "@/lib/portal-media";
import { requirePortalSession } from "@/lib/portal-page";
import { estimatePublishTimes } from "@/lib/portal-schedule";
import { shortDateTime, slotLabel } from "@/lib/portal-format";
import { PortalBadges } from "@/components/portal/portal-badges";
import { VideoActions } from "@/components/portal/video-actions";
import { PublishErrorCard } from "@/components/portal/publish-error-card";
import { explainPublishError } from "@/lib/portal-publish-error";
import { isInstagramBlocked } from "@/lib/portal-instagram";
import { IconChevronLeft, IconClock, IconExternal, IconHourglass } from "@/components/portal/icons";
import { calendarDaysUntil, deletionLabel, videoStaysLabel } from "@/lib/retention-rules";
import { publicationLabel } from "@/lib/portal-format";
import { videoTitle, youtubeVideoUrl } from "@/lib/youtube";
import { YoutubeTitleField } from "@/components/portal/youtube-title-field";
import { CopyCaptionButton } from "@/components/portal/copy-caption-button";
import { tiktokCaption } from "@/lib/tiktok-caption";
import { archiveDeletable } from "@/lib/portal-archive";

export const dynamic = "force-dynamic";

export default async function PortalVideoPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePortalSession();
  const { id } = await params;
  const scoped = getClientScopedDb(session);
  const now = new Date();
  const [found, settings, queue, instagram, activeOthers] = await Promise.all([
    scoped.posts.findById(id),
    scoped.settings.get(),
    scoped.posts.listQueue(),
    scoped.client.instagramHealth(now),
    scoped.platforms.activeOthers(),
  ]);
  // V13c: arşiv videosu da bu ekranda açılıyor (Arşiv sekmesi, "aynı video" linki).
  const video = found ?? (await scoped.archive.findById(id));
  // Başka müşterinin videosu da "yok": kapsamlı sorgu satırı hiç döndürmez.
  if (!video || video.status === "draft") notFound();
  const detail = await toDetail(video, session.clientId, activeOthers);
  const archive = video.isArchive;
  const timezone = settings?.timezone ?? "Europe/Istanbul";

  // Yayın satırı: kuyruk ekranıyla AYNI tahmin (`projectSchedule`). Takvimde
  // yoksa saat uydurulmuyor, nedeni yazılıyor. Instagram bağlantısı yoksa
  // tick slotları boş geçiyor: saat yazmak yalan olur (kuyruk ekranıyla aynı).
  const blocked = isInstagramBlocked(instagram);
  const eta = blocked ? undefined : estimatePublishTimes(queue, settings, now).get(detail.id);
  // V13c: YouTube başlığı, YouTube'a yükleme başlamadan düzenlenebilir —
  // kanal bağlı ve çalışıyorsa (aksi hâlde başlığın gideceği yer yok).
  const youtubePub = detail.publications.find((pub) => pub.platform === "youtube");
  // V13d: taslak açıklamasız gidiyor; gönderilmiş ya da yoldaysa kopyalama düğmesi.
  const tiktokPub = detail.publications.find((pub) => pub.platform === "tiktok");
  const showCopy =
    Boolean(detail.caption.trim()) &&
    (tiktokPub?.status === "published" || tiktokPub?.status === "claimed" || tiktokPub?.status === "uploading");
  const titleEditable =
    activeOthers.includes("youtube") &&
    (detail.status === "pending" || detail.status === "approved") &&
    (!youtubePub || youtubePub.status === "failed" || youtubePub.status === "failed_permanent");
  const position = queue.findIndex((v) => v.id === detail.id);
  // "Instagram'da", "YouTube'da" ya da "Instagram ve YouTube'da" — videonun çıktığı yerler.
  const platformsLabel = publishedOn(detail);
  const inQueue = detail.queuePosition !== null;
  const captionBusy = detail.captionStatus === "pending" || detail.captionStatus === "generating";
  const publishError =
    detail.publishStatus === "failed" ? explainPublishError(detail.publishError) : null;
  // V9 saklama sayaçları — müşterinin saat diliminde takvim günü.
  const deleteDays = detail.deletesAt ? calendarDaysUntil(detail.deletesAt, now, timezone) : null;
  const staysDays = detail.videoKeptUntil ? calendarDaysUntil(detail.videoKeptUntil, now, timezone) : null;
  const expiry =
    deleteDays === null ? null : (
      <div className="p-expiry-row">
        <IconHourglass size={16} />
        <div>
          <strong>{deletionLabel(deleteDays)}</strong>
          <span>
            Video, caption&apos;ı ve kareleri kalıcı olarak silinir. Yayınlamak istersen önce kuyruğa geri
            al.
          </span>
        </div>
      </div>
    );

  let kicker = "YAYIN";
  let when: string;
  if (archive) {
    // Arşiv Instagram'a gitmez; ne zaman çıkacağı platform satırlarında.
    kicker = "ARŞİV";
    when = "YouTube ve TikTok'a sırayla gider";
  } else if (detail.publishStatus === "published" || detail.publishStatus === "duplicate") {
    kicker = "YAYINLANDI";
    when = detail.publishedAt ? shortDateTime(detail.publishedAt, timezone) : "Instagram'da";
  } else if (detail.publishStatus === "publishing") {
    when = "Şu an yayınlanıyor";
  } else if (detail.publishStatus === "failed" && inQueue) {
    // Başarısız video tick'te kendiliğinden yeniden denenmez; "Tekrar dene" bekler.
    when = "Tekrar denemeni bekliyor";
  } else if (!inQueue) {
    when = "Kuyruk dışında";
  } else if (blocked) {
    when = "Instagram bağlantısı bekleniyor";
  } else if (eta) {
    when = slotLabel(eta, timezone, now);
  } else if (!settings) {
    when = "Yayın saati seçilmedi";
  } else if (settings.paused) {
    when = "Yayınlar duraklatıldı";
  } else if (captionBusy) {
    when = "Caption hazır olunca takvime girer";
  } else {
    when = "Takvimde değil";
  }

  return (
    <main className="p-page p-page--detail">
      <div className="p-detail-top">
        <Link href={archive ? "/portal?sekme=arsiv" : "/portal"} className="p-back">
          <IconChevronLeft size={20} />
          {archive ? "Arşiv" : "Kuyruk"}
        </Link>
        <span className="p-badges">
          <PortalBadges video={detail} large limit={1} />
        </span>
      </div>

      <div className="p-detail-body">
        <h1 className="sr-only">Video detayı</h1>
        {detail.videoArchived ? (
          // Yayından 2 gün sonra dosya R2'den kalktı (V9); kapak kaldı, video Instagram'da.
          <div className="p-player p-player--archived">
            {detail.coverUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={detail.coverUrl} alt="" />
            )}
            <div className="p-archive-text">
              <span className="p-archive-kicker">KAPAK</span>
              <span className="p-archive-title">Video artık {platformsLabel} duruyor</span>
              <span className="p-archive-body">
                Yer açmak için yayından sonra buradan kaldırıldı. İzlemek için {platformsLabel} aç.
              </span>
            </div>
          </div>
        ) : (
        <div className="p-player">
          {detail.videoUrl ? (
            // `autoPlay` yok: sayfa açılır açılmaz ses çalmasın (onay sayfasıyla aynı karar).
            <video
              src={detail.videoUrl}
              poster={detail.coverUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              aria-label="Video önizlemesi"
            />
          ) : (
            <p className="p-player-empty">Video şu an gösterilemiyor (depolama bağlantısı yok).</p>
          )}
        </div>
        )}
        {staysDays !== null && (
          <p className="p-hcard-stays">
            <IconClock size={14} />
            {videoStaysLabel(staysDays)}, sonra yalnızca {platformsLabel}.
          </p>
        )}

        <div className="p-when">
          <div className="p-when-text">
            <span className="p-kicker p-kicker--accent">{kicker}</span>
            <span className="p-when-value">{when}</span>
          </div>
          {position >= 0 && <span className="p-when-side">Sırada {position + 1}.</span>}
        </div>

        {expiry && <div className="p-note p-note--danger">{expiry}</div>}
        {publishError && <PublishErrorCard error={publishError} />}
        {detail.captionStatus === "failed" && detail.captionError && (
          <p className="p-note p-note--danger">Caption üretilemedi: {detail.captionError}</p>
        )}
        {detail.igPermalink && (
          // Ana ekran uygulamasında `_blank` Instagram uygulamasına/Safari'ye
          // çıkar; portal penceresi yerinde kalır (V7-pwa §4.4).
          <a href={detail.igPermalink} target="_blank" rel="noopener noreferrer" className="p-ig-link">
            Instagram&apos;da gör
            <IconExternal size={16} />
          </a>
        )}

        {/* V13b — YouTube/TikTok satırları (V7 kanvası "V13-VideoDetay"). */}
        {(detail.publications.length > 0 || titleEditable) && (
          <section className="p-set" aria-labelledby="video-platformlar">
            <h2 className="p-kicker p-kicker--accent" id="video-platformlar">
              PLATFORMLAR
            </h2>
            {detail.publications.length > 0 && (
            <div className="p-set-card">
              {detail.publications.map((pub) => (
                <div key={pub.platform} className="p-set-row">
                  <span className="p-set-title">{pub.platform === "youtube" ? "YouTube" : "TikTok"}</span>
                  {pub.platform === "youtube" && pub.status === "published" && pub.externalId ? (
                    <a
                      href={youtubeVideoUrl(pub.externalId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-ig-link"
                    >
                      {publicationLabel(pub.status, pub.publishedAt)}
                      <IconExternal size={16} />
                    </a>
                  ) : (
                    <span className="p-set-sub">
                      {publicationLabel(pub.status, pub.publishedAt, pub.platform === "tiktok" ? "tiktok" : "youtube")}
                    </span>
                  )}
                </div>
              ))}
            </div>
            )}
            {/* TikTok en fazla 5 hashtag kabul ediyor: kopyalanan metin ona göre kısaltılmış. */}
            {showCopy && <CopyCaptionButton caption={tiktokCaption(detail.caption)} />}
            {titleEditable ? (
              <YoutubeTitleField
                id={detail.id}
                initial={detail.youtubeTitle}
                fallback={videoTitle(null, detail.caption)}
              />
            ) : (
              detail.youtubeTitle && <p className="p-set-sub">YouTube başlığı: {detail.youtubeTitle}</p>
            )}
          </section>
        )}

        <VideoActions
          id={detail.id}
          caption={detail.caption}
          status={detail.status}
          captionStatus={detail.captionStatus}
          publishStatus={detail.publishStatus}
          inQueue={inQueue}
          archive={archive}
          captionStuck={isCaptionStuck(video, now)}
          retryNote={
            publishError?.retryUseless
              ? "Aynı dosyayla tekrar denemek büyük ihtimalle yine başarısız olur."
              : undefined
          }
          canDelete={
            archive
              ? archiveDeletable(detail)
              : !inQueue &&
            detail.status !== "draft" &&
                // V13b: YouTube/TikTok'a gitmiş video silinmez (sunucu da reddeder).
                detail.publications.length === 0 &&
                (detail.publishStatus === "idle" || detail.publishStatus === "failed")
          }
        />
      </div>
    </main>
  );
}

/** Videonun çıktığı platformlar, bulunma ekiyle: "Instagram ve YouTube'da". */
function publishedOn(detail: {
  publishStatus: string;
  publications: { platform: string; status: string }[];
}): string {
  const names: string[] = [];
  if (detail.publishStatus === "published" || detail.publishStatus === "duplicate") names.push("Instagram");
  for (const pub of detail.publications) {
    if (pub.status === "published") names.push(pub.platform === "youtube" ? "YouTube" : "TikTok");
  }
  if (names.length === 0) names.push("Instagram");
  const last = names[names.length - 1];
  // Ek son kelimeye uyar: "TikTok'ta", ötekiler "'da".
  const locative = `${last}${last === "TikTok" ? "'ta" : "'da"}`;
  return names.length === 1 ? locative : `${names.slice(0, -1).join(", ")} ve ${locative}`;
}
