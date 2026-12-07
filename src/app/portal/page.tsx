import Link from "next/link";
import type { ReactNode } from "react";
import { getClientScopedDb, type PortalVideo } from "@/lib/client-scoped-db";
import { toCard } from "@/lib/portal-media";
import { requirePortalSession } from "@/lib/portal-page";
import { getPortalContext } from "@/lib/portal-app";
import { estimatePublishTimes, queueRunway } from "@/lib/portal-schedule";
import {
  formatTime,
  runwaySummary,
  slotDayLabel,
  slotWeekdayLabel,
  type RunwaySummary,
} from "@/lib/portal-format";
import { PortalShell } from "@/components/portal/portal-shell";
import { QueueBoard, type QueueCard } from "@/components/portal/queue-board";
import { OutsideList } from "@/components/portal/outside-list";
import { InstallHint } from "@/components/portal/install-hint";
import { IconClock, IconMegaphone, IconPlay } from "@/components/portal/icons";
import { isAdEligible } from "@/lib/ads";
import { adProjectionText, nextAdProjection } from "@/lib/portal-ads";
import { isInstagramBlocked } from "@/lib/portal-instagram";
import { calendarDaysUntil, deletionLabel } from "@/lib/retention-rules";
import { ArchiveView } from "@/components/portal/archive-view";
import { archiveCounts, archivePlatformState } from "@/lib/portal-archive";
import { r2Configured } from "@/lib/storage-r2";
import { archiveVideosLeft, averagePostBytes } from "@/lib/storage-usage";
import { firstCaptionLine } from "@/lib/portal-format";

export const dynamic = "force-dynamic";

async function cardsFor(
  videos: PortalVideo[],
  clientId: string,
  timezone: string,
  now: Date
): Promise<(QueueCard & OutsideExtras)[]> {
  const cards = await Promise.all(videos.map((v) => toCard(v, clientId)));
  // İstemci bileşenine yalnızca kartın ihtiyacı olan alanlar geçer. Silme
  // sayacı (V9) burada, müşterinin saat diliminde metne çevrilir: istemci
  // bileşeni saat dilimini bilmiyor ve "yarın"ı telefonun saatine göre
  // hesaplamamalı.
  return cards.map((c) => {
    const days = c.deletesAt ? calendarDaysUntil(c.deletesAt, now, timezone) : null;
    return {
    id: c.id,
    caption: c.caption,
    status: c.status,
    captionStatus: c.captionStatus,
    publishStatus: c.publishStatus,
    publishError: c.publishError,
    coverUrl: c.coverUrl,
    deleteLabel: days === null ? null : deletionLabel(days),
    deleteSoon: days !== null && days <= 1,
    };
  });
}

type OutsideExtras = {
  /** "3 gün sonra silinecek" — yalnızca kuyruk dışı kartta dolu. */
  deleteLabel: string | null;
  /** Son gün (yarın/bugün): sayaç koyulaşır. */
  deleteSoon: boolean;
};

/**
 * "Sıradaki yayın" kartı. Tahmin yoksa kart boş kalmıyor, NEDENİNİ söylüyor
 * (saat yok / duraklatıldı / caption bekleniyor): kullanıcının kuyruk ekranında
 * ilk sorduğu soru "bir sonraki video ne zaman çıkıyor" ve "hiçbir zaman"
 * cevabının sebebi en az o kadar önemli.
 */
function NextCard({
  href,
  kicker = "SIRADAKİ YAYIN",
  alert,
  when,
  sub,
  small,
  thumb,
  runway,
}: {
  href?: string;
  kicker?: string;
  /** Yayın akışı durdu: başlığın önünde uyarı noktası. */
  alert?: boolean;
  when: string;
  sub: ReactNode;
  small?: boolean;
  thumb?: { coverUrl: string | null };
  runway?: RunwayRow;
}) {
  const body = (
    <>
      <span className="p-next-row">
        <span className="p-next-text">
          <span className="p-next-kicker">
            {alert && <span className="p-next-dot" aria-hidden="true" />}
            {kicker}
          </span>
          <span className={`p-next-when${small ? " p-next-when--sm" : ""}`}>{when}</span>
          <span className="p-next-sub">{sub}</span>
        </span>
        {thumb && (
          <span className="p-next-thumb" aria-hidden="true">
            {thumb.coverUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumb.coverUrl} alt="" />
            )}
            <IconPlay size={22} />
          </span>
        )}
      </span>
      {runway && <RunwayLine {...runway} />}
    </>
  );
  return href ? (
    <Link href={href} className="p-next">
      {body}
    </Link>
  ) : (
    <section className="p-next" aria-label="Sıradaki yayın">
      {body}
    </section>
  );
}

type RunwayRow = Pick<RunwaySummary, "headline" | "level"> & { sub?: string };

/**
 * "Kuyruk kaç gün yeter" — sıradaki yayın kartının alt satırı (V7 tasarımı,
 * varyant B). Rakam caption'ı hazır videolarla: tick'in gerçekten
 * yayınlayacakları.
 */
function RunwayLine({ headline, sub, level }: RunwayRow) {
  return (
    <span className={`p-next-runway${level === "low" ? " p-next-runway--low" : ""}`}>
      <span className="p-next-runway-main">
        <span className="p-next-kicker">KUYRUK</span>
        <span className="p-next-runway-head">{headline}</span>
        {sub && <span className="p-next-runway-sub">{sub}</span>}
      </span>
    </span>
  );
}

/**
 * V13c — "Kuyruk | Arşiv" sekmeleri (kanvas "V13-Kuyruk"/"V13-Arsiv"). Sekme
 * URL'de (`?sekme=arsiv`): Yükle ekranının "Arşive git"i ve geri tuşu doğru
 * sekmeye dönsün. Bağlantı, sekme düğmesi değil — her biri ayrı sayfa çizimi.
 */
function QueueTabs({ active }: { active: "queue" | "archive" }) {
  return (
    <nav className="p-seg" aria-label="Kuyruk ve arşiv">
      <Link href="/portal" className="p-seg-tab" aria-current={active === "queue" ? "page" : undefined}>
        Kuyruk
      </Link>
      <Link
        href="/portal?sekme=arsiv"
        className="p-seg-tab"
        aria-current={active === "archive" ? "page" : undefined}
      >
        Arşiv
      </Link>
    </nav>
  );
}

async function ArchiveTab({
  scoped,
  clientId,
  timezone,
  now,
}: {
  scoped: ReturnType<typeof getClientScopedDb>;
  clientId: string;
  timezone: string;
  now: Date;
}) {
  const [videos, usage] = await Promise.all([
    scoped.archive.list(),
    r2Configured() ? scoped.storage.usage().catch(() => null) : Promise.resolve(null),
  ]);
  const cards = await Promise.all(videos.map((v) => toCard(v, clientId)));
  return (
    <ArchiveView
      counts={archiveCounts(videos)}
      room={usage ? archiveVideosLeft(usage.totalBytes, averagePostBytes(usage)) : null}
      cards={cards.map((card) => ({
        id: card.id,
        title:
          card.captionStatus === "ready" || card.caption
            ? firstCaptionLine(card.caption) || "Caption yok"
            : "Caption hazırlanıyor",
        coverUrl: card.coverUrl,
        youtube: archivePlatformState(card.publications, "youtube", timezone, now),
        tiktok: archivePlatformState(card.publications, "tiktok", timezone, now),
      }))}
    />
  );
}

export default async function PortalQueuePage({
  searchParams,
}: {
  searchParams?: Promise<{ sekme?: string }>;
}) {
  const session = await requirePortalSession();
  const scoped = getClientScopedDb(session);
  const now = new Date();
  const tab = (await searchParams)?.sekme === "arsiv" ? "archive" : "queue";
  if (tab === "archive") {
    const [client, settings, { app }] = await Promise.all([
      scoped.client.get(),
      scoped.settings.get(),
      getPortalContext(),
    ]);
    return (
      <PortalShell
        title="Kuyruk"
        brand={{ name: client?.name ?? app.name, iconSrc: `${app.iconBase}/icon-192.png` }}
      >
        <QueueTabs active="archive" />
        <ArchiveTab
          scoped={scoped}
          clientId={session.clientId}
          timezone={settings?.timezone ?? "Europe/Istanbul"}
          now={now}
        />
      </PortalShell>
    );
  }
  const [client, queue, outside, settings, { app }, instagram, ads] = await Promise.all([
    scoped.client.get(),
    scoped.posts.listQueue(),
    scoped.posts.listOutside(),
    scoped.settings.get(),
    getPortalContext(),
    scoped.client.instagramHealth(now),
    scoped.ads.list(),
  ]);
  const blocked = isInstagramBlocked(instagram);
  // V12b: reklam açıksa kuyrukta tek satır — reklam ek paylaşım, videoların
  // sırasını değiştirmiyor; ayrıntısı Reklamlar sekmesinde.
  const adProjection = settings?.adsEnabled
    ? await nextAdProjection({
        scoped,
        settings,
        queue,
        poolSize: ads.filter((ad) => isAdEligible(ad)).length,
        instagramBlocked: blocked,
        now,
      })
    : null;
  const timezone = settings?.timezone ?? "Europe/Istanbul";
  const [queueCards, outsideCards] = await Promise.all([
    cardsFor(queue, session.clientId, timezone, now),
    cardsFor(outside, session.clientId, timezone, now),
  ]);
  // Tahmin, tick'in kurallarıyla (V4 `projectSchedule`): takvimde olmayan
  // kartta (caption'ı hazır olmayan) hiçbir şey yazmaz.
  // Instagram bağlantısı yoksa tick slotları boş geçiyor: saat yazmak yalan olur.
  const etaTimes = blocked ? new Map<string, Date>() : estimatePublishTimes(queue, settings, now);
  const etas = Object.fromEntries(
    [...etaTimes].map(([id, at]) => [id, `${slotDayLabel(at, timezone, now)} ${formatTime(at, timezone)}`])
  );
  const next = [...etaTimes].sort((a, b) => a[1].getTime() - b[1].getTime())[0];
  const nextCard = next ? queueCards.find((c) => c.id === next[0]) : undefined;
  // Aynı `now`: gösterge ile "Sıradaki yayın" aynı anı baz alsın.
  const runway = runwaySummary(queueRunway(queue, settings, now), timezone, now);

  let nextView: ReactNode;
  if (blocked && settings && !settings.paused) {
    // Tick bu durumda videoyu harcamadan slotu boş geçiyor ve ajansa haber
    // veriyor (queue/tick `runSlot`). Bağlantıyı yalnızca ajans onarır.
    nextView = (
      <NextCard
        kicker="YAYINLAR DURDU"
        alert
        small
        when={instagram.state === "missing" ? "Instagram bağlı değil" : "Instagram bağlantısı koptu"}
        sub="Videoların harcanmıyor, sırayla bekliyor. Ajansına haber verdik; bağlantı yenilenince kuyruk kaldığı yerden sürer."
      />
    );
  } else if (!settings) {
    nextView = (
      <NextCard
        href="/portal/ayarlar"
        small
        when="Saat seçilmedi"
        sub="Yayın saatlerini kaydedince kuyruk başlar · Ayarlar"
      />
    );
  } else if (settings.paused) {
    nextView = (
      <NextCard
        href="/portal/ayarlar"
        small
        when="Duraklatıldı"
        sub="Kuyruk yerinde bekliyor · Ayarlar'dan devam ettir"
      />
    );
  } else if (next) {
    nextView = (
      <NextCard
        href={`/portal/video/${next[0]}`}
        // Gün adıyla ("Perşembe · 19:00"): yayın günleri seçiliyken sıradaki
        // yayın birkaç gün sonra olabilir; kart ritmi tek bakışta söylesin.
        when={`${slotWeekdayLabel(next[1], timezone, now)} · ${formatTime(next[1], timezone)}`}
        sub="Sıradaki video yayınlanır"
        thumb={{ coverUrl: nextCard?.coverUrl ?? null }}
        runway={runway && runway.level !== "empty" ? runway : undefined}
      />
    );
  } else if (queueCards.length === 0) {
    nextView = (
      <NextCard
        href="/portal/yukle"
        small
        when="Kuyruk boş"
        sub="Video yükle, sırası gelince yayınlansın"
      />
    );
  } else {
    nextView = (
      <NextCard
        small
        when="Caption bekleniyor"
        sub="Caption'ı hazır olan ilk video sıradaki saatte yayınlanır"
      />
    );
  }

  return (
    <PortalShell
      title="Kuyruk"
      brand={{ name: client?.name ?? app.name, iconSrc: `${app.iconBase}/icon-192.png` }}
    >
      <QueueTabs active="queue" />
      {nextView}
      {adProjection && (
        <Link href="/portal/reklamlar" className="p-next-ad">
          <IconMegaphone size={18} />
          <span>
            Sıradaki reklam: <strong>{adProjectionText(adProjection, timezone, now)}</strong>
          </span>
        </Link>
      )}
      {instagram.state === "expiring" && settings && !settings.paused && (
        <p className="p-note p-note--warn" role="status">
          <IconClock size={18} />
          <span>
            <strong>Instagram bağlantısı {instagram.daysLeft} gün içinde bitiyor</strong>
            <br />
            Ajansın yenilemezse yayınlar durur (son gün: {slotDayLabel(instagram.expiresAt, timezone, now)}
            ). Haber vermen yeter, videoların beklemede kalır.
          </span>
        </p>
      )}
      <InstallHint />

      <div className="p-section-head">
        <h2 className="p-h2">
          {queueCards.length > 0 ? `Sırada ${queueCards.length} video` : "Sıra"}
        </h2>
        {queueCards.length > 1 && <span className="p-hint">Oklarla sırala</span>}
      </div>
      <QueueBoard cards={queueCards} etas={etas} />

      {/* Bölüm başlığı listenin içinde: son kart da gidince bölüm kalkar ama
          "Video silindi" bildirimi (bileşenin durumu) yerinde kalır. Eskiden
          bölüm burada koşullu çiziliyordu ve bildirim bölümle birlikte gidiyordu. */}
      <OutsideList cards={outsideCards} />
    </PortalShell>
  );
}
