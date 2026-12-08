"use client";

import { useState } from "react";

/**
 * V13d — TikTok taslağı açıklamasız geliyor (`inbox/video/init` metin
 * almıyor). Müşteri açıklamayı buradan kopyalayıp TikTok'un düzenleme
 * ekranına yapıştırıyor; bildirim (`tiktokDraftPush`) bu sayfaya getirir.
 *
 * `navigator.clipboard` yalnızca güvenli bağlamda ve kullanıcı dokunuşuyla
 * çalışıyor (iOS ana ekran uygulaması dahil). Desteklenmezse metin seçili
 * bir alanda gösterilir ki elle kopyalanabilsin — sessizce "kopyalandı"
 * demek, müşteriyi boş açıklamayla paylaşmaya götürürdü.
 */
export function CopyCaptionButton({ caption }: { caption: string }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard yok");
      await navigator.clipboard.writeText(caption);
      setState("copied");
    } catch {
      setState("manual");
    }
  }

  return (
    <div className="p-copy-caption">
      <button type="button" className="p-btn p-btn--outline p-btn--block" onClick={copy}>
        {state === "copied" ? "Açıklama kopyalandı" : "Açıklamayı kopyala"}
      </button>
      {state === "copied" && (
        <p className="p-note p-note--ok p-note--sm" role="status">
          TikTok&apos;taki bildirime dokun, açıklama alanına yapıştır ve paylaş.
        </p>
      )}
      {state === "manual" && (
        <>
          <p className="p-note p-note--warn p-note--sm" role="status">
            Otomatik kopyalanamadı. Metni basılı tutup kopyala:
          </p>
          <textarea
            className="p-textarea"
            readOnly
            value={caption}
            aria-label="TikTok açıklaması"
            rows={6}
            onFocus={(event) => event.currentTarget.select()}
          />
        </>
      )}
    </div>
  );
}
