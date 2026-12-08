"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { PlatformView } from "@/lib/portal-platforms";
import type { ChannelPlatform } from "@/lib/channels";
import { DAY_PRESETS, WEEKDAYS, dayCountLabel, presetFor } from "@/lib/portal-format";
import { IconClose } from "@/components/portal/icons";
import { sortSlots, suggestSlot } from "@/components/portal/settings-form";

/**
 * V13b — Ayarlar › "Platformlar": YouTube'u bağla/kes, YouTube saatleri.
 * Tasarım: V7 kanvası "V13 · Çok platform" satırı, `V13-Platformlar`.
 *
 * Yayın ayarları formundan AYRI kayıt (kendi "Kaydet"i, kendi ucu
 * `/api/portal/platforms`): eski PWA formu bu alanları bilmediği için tek
 * PUT'ta birleştirmek onları sıfırlardı.
 *
 * Günler platformun KENDİ seçimi, Instagram kartıyla aynı düzende
 * (2026-12-07 kullanıcı kararı; ilk sürüm Instagram'ın günlerini paylaşıp
 * yalnızca saat soruyordu, "Bu saatlerde paylaş" anahtarıyla). Anahtar
 * kalktı: gün ya da saat seçilmemişse platform kapalı. Instagram formundaki
 * "en az bir gün" bekçisi burada YOK — boş seçim tam da kapatmanın yolu.
 *
 * Bağlama: sunucu sağlayıcının onay adresini döner, tarayıcı oraya gider;
 * dönüşte sayfa `?kanal=youtube|tiktok&durum=...` ile açılır ve sonucu üstte
 * söyler.
 */

export type ConnectNotice = "bagli" | "iptal" | "hata" | "gecersiz" | "hesap" | "izin" | null;

const NOTICE_TEXT: Record<ChannelPlatform, Record<Exclude<ConnectNotice, null>, { ok: boolean; text: string }>> = {
  youtube: {
    bagli: { ok: true, text: "YouTube kanalın bağlandı. Saatlerini seçip kaydet." },
    iptal: { ok: false, text: "Google ekranında vazgeçildi; kanal bağlanmadı." },
    hata: { ok: false, text: "YouTube bağlanamadı. Biraz sonra yeniden dene." },
    gecersiz: { ok: false, text: "Bağlantı isteğinin süresi dolmuş. Yeniden \"YouTube'u bağla\"ya bas." },
    hesap: { ok: false, text: "Bu bağlantı başka bir hesapla başlatılmış; kanal bağlanmadı." },
    izin: { ok: false, text: "Google ekranında gereken izin verilmedi; kanal bağlanmadı." },
  },
  tiktok: {
    bagli: { ok: true, text: "TikTok hesabın bağlandı. Saatlerini seçip kaydet." },
    iptal: { ok: false, text: "TikTok ekranında vazgeçildi; hesap bağlanmadı." },
    hata: { ok: false, text: "TikTok bağlanamadı. Biraz sonra yeniden dene." },
    gecersiz: { ok: false, text: "Bağlantı isteğinin süresi dolmuş. Yeniden \"TikTok'u bağla\"ya bas." },
    hesap: { ok: false, text: "Bu bağlantı başka bir hesapla başlatılmış; hesap bağlanmadı." },
    // TikTok onay ekranında izinler tek tek kapatılabiliyor.
    izin: {
      ok: false,
      text: "TikTok ekranında \"video yükleme\" izni kapatılmış; hesap bağlanmadı. Yeniden bağlarken o izni açık bırak.",
    },
  },
};

/** Sağlayıcıya göre bağlama açıklaması: TikTok'ta video taslak olarak gider. */
const CONNECT_HINT: Record<ChannelPlatform, string> = {
  youtube:
    "Kanalını bağladığında arşiv ve yeni videolar YouTube Shorts'a da gider. Google'da hangi kanalı seçeceğini sen belirlersin.",
  tiktok:
    "Hesabını bağladığında videolar seçtiğin saatlerde TikTok gelen kutuna taslak olarak gider. Açıklamayı portaldan kopyalayıp TikTok'ta sen yayınlarsın.",
};

export function PlatformsCard({
  initial,
  notice,
  noticePlatform = "youtube",
}: {
  initial: PlatformView[];
  notice: ConnectNotice;
  noticePlatform?: ChannelPlatform;
}) {
  const noticeText = notice ? NOTICE_TEXT[noticePlatform][notice] : null;
  return (
    <section className="p-set" aria-labelledby="ayar-platformlar">
      <h2 className="p-kicker p-kicker--accent" id="ayar-platformlar">
        PLATFORMLAR
      </h2>
      {noticeText && (
        <p className={`p-note ${noticeText.ok ? "p-note--ok" : "p-note--warn"}`} role="status">
          {noticeText.text}
        </p>
      )}
      {initial.map((view) => (
        <PlatformRow key={view.platform} initial={view} />
      ))}
    </section>
  );
}

function PlatformRow({ initial }: { initial: PlatformView }) {
  const router = useRouter();
  const [days, setDays] = useState<number[]>(initial.days);
  const [slots, setSlots] = useState<string[]>(initial.slots.length > 0 ? initial.slots : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const connected = initial.status === "connected";
  const titleId = `platform-${initial.platform}`;

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/portal/channels/${initial.platform}/connect`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.url !== "string") {
        setError(data.error ?? "Bağlantı başlatılamadı");
        setBusy(false);
        return;
      }
      window.location.href = data.url;
    } catch {
      setError("Bağlantı hatası, tekrar dene");
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!window.confirm(`${initial.label} bağlantısı kesilsin mi? Bekleyen videolar harcanmaz.`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/portal/channels/${initial.platform}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Bağlantı kesilemedi");
        return;
      }
      router.refresh();
    } catch {
      setError("Bağlantı hatası, tekrar dene");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/portal/platforms", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: initial.platform, days, slots: slots.filter(Boolean) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Kaydedilemedi");
        return;
      }
      const view = (data.platforms as PlatformView[]).find((p) => p.platform === initial.platform);
      if (view) {
        setSlots(view.slots);
        setDays(view.days);
      }
      setSaved(true);
      router.refresh();
    } catch {
      setError("Bağlantı hatası, tekrar dene");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-set-card p-platform" aria-labelledby={titleId}>
      <div className="p-set-head">
        <span className="p-set-title" id={titleId}>
          {initial.label}
        </span>
        <span className="p-set-sub">
          {!initial.connectable || !initial.configured
            ? "Yakında"
            : connected
              ? `Bağlı · ${initial.displayName ?? initial.label}`
              : initial.status === "revoked"
                ? "Bağlantı koptu"
                : "Bağlı değil"}
        </span>
      </div>

      {initial.connectable && initial.configured && !connected && (
        <>
          <p className="p-set-sub">
            {initial.status === "revoked"
              ? "İzin geri alınmış ya da süresi dolmuş. Videolar harcanmadı; yeniden bağlayınca kaldığı yerden sürer."
              : CONNECT_HINT[initial.platform]}
          </p>
          <button type="button" className="p-btn p-btn--primary p-btn--block" disabled={busy} onClick={connect}>
            {initial.status === "revoked" ? "Yeniden bağla" : `${initial.label}'u bağla`}
          </button>
        </>
      )}

      {connected && (
        <>
          <div className="p-set-group">
            <div className="p-set-head">
              <span className="p-set-title">Günler</span>
              <span className="p-set-sub">{days.length === 0 ? "Gün seçilmedi" : dayCountLabel(days)}</span>
            </div>
            <div className="p-days" role="group" aria-label={`${initial.label} yayın günleri`}>
              {WEEKDAYS.map((day) => {
                const picked = days.includes(day.iso);
                return (
                  <button
                    key={day.iso}
                    type="button"
                    className="p-day"
                    aria-pressed={picked}
                    aria-label={day.long}
                    onClick={() =>
                      setDays((prev) =>
                        (picked ? prev.filter((d) => d !== day.iso) : [...prev, day.iso]).sort((a, b) => a - b)
                      )
                    }
                  >
                    {day.short}
                  </button>
                );
              })}
            </div>
            <div className="p-presets">
              {DAY_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="p-preset"
                  aria-pressed={presetFor(days) === preset.label}
                  onClick={() => setDays([...preset.days])}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-set-divider" aria-hidden="true" />

          <div className="p-set-group">
            <div className="p-set-head">
              <span className="p-set-title">Saatler</span>
              <span className="p-set-sub">
                Günde {slots.filter(Boolean).length} / {initial.maxSlots}
              </span>
            </div>
            <div className="p-chips">
              {slots.map((slot, index) => (
                <span key={index} className="p-chip">
                  <span className="p-chip-time" aria-hidden="true">
                    {slot || "--:--"}
                  </span>
                  <input
                    type="time"
                    aria-label={`${initial.label} ${index + 1}. saat`}
                    value={slot}
                    onChange={(e) => setSlots((prev) => prev.map((s, i) => (i === index ? e.target.value : s)))}
                  />
                  <button
                    type="button"
                    className="p-chip-x"
                    aria-label={`${slot || "Boş"} saatini kaldır`}
                    onClick={() => setSlots((prev) => prev.filter((_, i) => i !== index))}
                  >
                    <IconClose size={14} strokeWidth={2.4} />
                  </button>
                </span>
              ))}
              {slots.length < initial.maxSlots && (
                <button
                  type="button"
                  className="p-chip-add"
                  onClick={() => setSlots((prev) => sortSlots([...prev, suggestSlot(prev)]))}
                >
                  + Saat ekle
                </button>
              )}
            </div>
          </div>

          <p className="p-set-sub">
            Günde en fazla {initial.maxSlots} video, saatler arası en az 30 dakika.
            {initial.platform === "tiktok" &&
              " TikTok, yayınlanmamış en fazla 5 taslağa izin veriyor: taslakları açıp paylaştıkça yenileri gelir."}
          </p>
          <div className="p-platform-actions">
            <button type="button" className="p-btn p-btn--primary" disabled={busy} onClick={save}>
              Kaydet
            </button>
            <button type="button" className="p-btn p-btn--outline" disabled={busy} onClick={disconnect}>
              Bağlantıyı kes
            </button>
          </div>
          {saved && (
            <p className="p-note p-note--ok p-note--sm" role="status">
              Kaydedildi.
            </p>
          )}
        </>
      )}

      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
