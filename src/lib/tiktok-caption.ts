/**
 * V13d — TikTok'a yapıştırılacak açıklama. TikTok bir gönderide en fazla 5
 * hashtag kabul ediyor (2026-12-08, ilk taslaklar paylaşılırken görüldü);
 * caption ise Instagram için üretiliyor ve ~14 etiket taşıyor. Taslak
 * açıklamasız gittiği için müşteri metni portaldan kopyalıyor — kopyalanan
 * metin TikTok'a hazır olmalı, yoksa her taslakta etiketleri elle siler.
 *
 * Kalan: ilk 5 farklı hashtag, caption'daki sırasıyla (üretici en genel
 * etiketleri başa koyuyor). Fazlası metinden çıkarılır; metnin geri kalanı
 * ve satır yapısı aynen kalır. Instagram/YouTube'a giden caption'a dokunmaz.
 *
 * Saf: sayfa sunucuda hesaplayıp düğmeye düz metin verir.
 */

export const TIKTOK_MAX_HASHTAGS = 5;

/** `#` + harf/rakam/alt çizgi (Türkçe harfler dahil) — `youtube.ts > videoTags` ile aynı tanım. */
const HASHTAG = /#[\p{L}\p{N}_]+/gu;

export function tiktokCaption(caption: string, max: number = TIKTOK_MAX_HASHTAGS): string {
  const kept = new Set<string>();
  const trimmed = caption.replace(HASHTAG, (tag) => {
    const key = tag.toLocaleLowerCase("tr");
    if (kept.has(key)) return "";
    if (kept.size >= max) return "";
    kept.add(key);
    return tag;
  });
  return trimmed
    .split("\n")
    // Silinen etiketlerin bıraktığı çift boşlukları topla; satır başı/sonu boşluğu at.
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .join("\n")
    // Yalnız etiketten oluşan ve tamamen boşalan satırlar boş paragraf bırakmasın.
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
