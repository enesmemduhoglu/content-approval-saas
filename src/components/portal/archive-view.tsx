import Link from "next/link";
import type { ReactNode } from "react";
import { IconUpload, IconVideo } from "@/components/portal/icons";
import type { ArchiveCounts } from "@/lib/portal-archive";

/**
 * V13c — Kuyruk ekranının "Arşiv" sekmesi (kanvas "V13-Arsiv", sade hâli).
 * Sunucu bileşeni: veri ve metinler sayfada hazırlanıp buraya gelir.
 *
 * Kanvastaki "kalan video ~N günde biter" tahmini bilinçli olarak yok:
 * YouTube kotası, TikTok'un henüz bağlı olmaması ve tekrar dengesi onu
 * yanıltıcı yapıyordu; sayaçlar gerçek durumu söylüyor.
 */

export type ArchiveCard = {
  id: string;
  title: string;
  coverUrl: string | null;
  youtube: string;
  tiktok: string;
};

export function ArchiveView({
  counts,
  room,
  cards,
}: {
  counts: ArchiveCounts;
  /**
   * Kalan yer cümlesi. Düğüm, sayı değil: sayfa onu `Suspense` içinde
   * akıtıyor — R2'nin tamamını listelemek liste çizilmeden beklenmesin.
   */
  room: ReactNode;
  cards: ArchiveCard[];
}) {
  return (
    <>
      <section className="p-set" aria-labelledby="arsiv-durum">
        <h2 className="p-kicker p-kicker--accent" id="arsiv-durum">
          ARŞİV
        </h2>
        <div className="p-set-card p-archive-card">
          {counts.total === 0 ? (
            <p className="p-set-sub">
              Instagram&apos;da zaten olan eski videoları buraya yükle; YouTube ve TikTok&apos;a sırayla
              gider, Instagram&apos;a gitmez.
            </p>
          ) : (
            <>
              <ArchiveMeter label="YouTube" done={counts.youtube} total={counts.total} />
              <ArchiveMeter label="TikTok" done={counts.tiktok} total={counts.total} />
            </>
          )}
          <p className="p-set-sub">
            Arşive yüklediğin videoyu telefonundan silebilirsin: dosya, YouTube ve TikTok&apos;ta çıkana
            kadar burada durur.
            {room}
          </p>
          <Link href="/portal/yukle?hedef=arsiv" className="p-btn p-btn--primary p-btn--block">
            <IconUpload size={18} />
            Arşive yükle
          </Link>
        </div>
      </section>

      {cards.length > 0 && (
        <section className="p-hgroup" aria-labelledby="arsiv-liste">
          <div className="p-section-head">
            <h2 className="p-h2" id="arsiv-liste">
              Arşivdekiler
            </h2>
            <span className="p-hint">Yükleme sırasıyla</span>
          </div>
          <ul className="p-list" aria-label="Arşivdeki videolar">
            {cards.map((card) => (
              <li key={card.id} className="p-hcard">
                {/* Ön yükleme kapalı: her kart detay sayfasını ayrı bir sunucu
                    çağrısıyla önceden istiyordu; 17 kartta 17 eşzamanlı fonksiyon
                    sekmenin kendisiyle veritabanı için yarışıyordu (2026-12-07). */}
                <Link href={`/portal/video/${card.id}`} className="p-hcard-link" prefetch={false}>
                  {card.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={card.coverUrl} alt="" className="p-hcover" loading="lazy" />
                  ) : (
                    <span className="p-hcover p-cover--empty" aria-hidden="true">
                      <IconVideo size={20} />
                    </span>
                  )}
                  <span className="p-hcard-body">
                    <span className="p-hcard-caption">{card.title}</span>
                    <span className="p-archive-states">
                      YouTube · {card.youtube} &nbsp;·&nbsp; TikTok · {card.tiktok}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function ArchiveMeter({ label, done, total }: { label: string; done: number; total: number }) {
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="p-archive-meter">
      <div className="p-set-head">
        <span className="p-set-title">{label}</span>
        <span className="p-set-sub">
          {done} / {total}
        </span>
      </div>
      <div
        className="p-storage-bar"
        role="meter"
        aria-label={`${label} ilerlemesi`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={`${total} arşiv videosundan ${done} tanesi tamam`}
      >
        <span className="p-storage-fill" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** Kalan yer cümlesi; depolama okunamadıysa boş. Başında boşluk: önceki cümleye eklenir. */
export function archiveRoomText(room: number | null): string {
  if (room === null) return "";
  return room > 0 ? ` Arşive yaklaşık ${room} video daha sığar.` : " Arşiv alanı şu an dolu.";
}
