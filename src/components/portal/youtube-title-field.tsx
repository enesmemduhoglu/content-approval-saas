"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const MAX = 100;

/**
 * V13c — YouTube başlığını elle düzenleme (video detayı, "Platformlar"
 * bölümü). Boş bırakılırsa başlık caption'dan türetilir; o türetilmiş başlık
 * yer tutucu olarak görünür ki kullanıcı neyin gideceğini bilsin.
 *
 * Yalnızca YouTube'a yükleme başlamadan gösterilir (sayfa karar verir):
 * başlık yükleme anında gönderiliyor, sonradan değiştirmek bir şey yapmaz.
 */
export function YoutubeTitleField({
  id,
  initial,
  fallback,
}: {
  id: string;
  initial: string | null;
  /** Başlık boşsa YouTube'a gidecek, caption'dan türetilmiş başlık. */
  fallback: string;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = title.trim() !== (initial ?? "").trim();

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(`/api/portal/videos/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ youtubeTitle: title.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Kaydedilemedi");
        return;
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
    <div className="p-field">
      <div className="p-field-head">
        <label htmlFor="youtube-title" className="p-label">
          YouTube başlığı
        </label>
        <span className={`p-counter${title.length > MAX ? " p-counter--over" : ""}`}>
          {title.length} / {MAX}
        </span>
      </div>
      <div className="p-inline">
        <input
          id="youtube-title"
          type="text"
          className="p-input"
          maxLength={MAX}
          placeholder={fallback}
          value={title}
          disabled={busy}
          onChange={(e) => {
            setTitle(e.target.value);
            setSaved(false);
          }}
        />
        <button type="button" className="p-btn p-btn--primary" disabled={busy || !dirty} onClick={save}>
          Kaydet
        </button>
      </div>
      {error ? (
        <p className="p-error" role="alert">
          {error}
        </p>
      ) : saved ? (
        <p className="p-hint" role="status">
          Başlık kaydedildi.
        </p>
      ) : (
        <p className="p-hint">Boş bırakırsan caption&apos;ın ilk satırı kullanılır.</p>
      )}
    </div>
  );
}
