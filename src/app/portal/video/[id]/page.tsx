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
import { youtubeVideoUrl } from "@/lib/youtube";

export const dynamic = "force-dynamic";

export default async function PortalVideoPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePortalSession();
  const { id } = await params;
  const scoped = getClientScopedDb(session);
  const now = new Date();
  const [video, settings, queue, instagram] = await Promise.all([
    scoped.posts.findById(id),
    scoped.settings.get(),
    scoped.posts.listQueue(),
    scoped.client.instagramHealth(now),
  ]);
  // Başka müşterinin videosu da "yok": kapsamlı sorgu satırı hiç döndürmez.
  if (!video || video.status === "draft") notFound();
  const detail = await toDetail(video, session.clientId);
  const timezone = settings?.timezone ?? "Europe/Istanbul";

  // Yayın satırı: kuyruk ekranıyla AYNI tahmin (`projectSchedule`). Takvimde
  // yoksa saat uydurulmuyor, nedeni yazılıyor. Instagram bağlantısı yoksa
  // tick slotları boş geçiyor: saat yazmak yalan olur (kuyruk ekranıyla aynı).
  const blocked = isInstagramBlocked(instagram);
  const eta = blocked ? undefined : estimatePublishTimes(queue, settings, now).get(detail.id);
  const position = queue.findIndex((v) => v.id === detail.id);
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
  if (detail.publishStatus === "published" || detail.publishStatus === "duplicate") {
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
        <Link href="/portal" className="p-back">
          <IconChevronLeft size={20} />
          Kuyruk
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
              <span className="p-archive-title">Video artık Instagram&apos;da duruyor</span>
              <span className="p-archive-body">
                Yer açmak için yayından 2 gün sonra buradan kaldırıldı. İzlemek için Instagram&apos;da aç.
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
            {videoStaysLabel(staysDays)}, sonra yalnızca Instagram&apos;da.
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
        {detail.publications.length > 0 && (
          <section className="p-set" aria-labelledby="video-platformlar">
            <h2 className="p-kicker p-kicker--accent" id="video-platformlar">
              PLATFORMLAR
            </h2>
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
                    <span className="p-set-sub">{publicationLabel(pub.status, pub.publishedAt)}</span>
                  )}
                </div>
              ))}
            </div>
            {detail.youtubeTitle && (
              <p className="p-set-sub">YouTube başlığı: {detail.youtubeTitle}</p>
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
          captionStuck={isCaptionStuck(video, now)}
          retryNote={
            publishError?.retryUseless
              ? "Aynı dosyayla tekrar denemek büyük ihtimalle yine başarısız olur."
              : undefined
          }
          canDelete={
            !inQueue &&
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
