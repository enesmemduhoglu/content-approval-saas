import { describe, expect, it } from "vitest";
import { TIKTOK_MAX_HASHTAGS, tiktokCaption } from "@/lib/tiktok-caption";

// Canlıdaki gerçek caption (2026-12-08, "Beni seviyor musun?"): 14 etiket.
const CAPTION = `"Beni seviyor musun?" cümlesini İngilizceye nasıl çevireceğini merak ettin mi?

Önce soruyla başlıyoruz: "Do". Kime soruyoruz? Karşımızdakine, yani "you".

· Beni seviyor musun? → Do you love me?

Kaydet, lazım olduğunda hatırlarsın.

#ingilizce #ingilizceöğreniyorum #ingilizcepratik #günlükingilizce #ingilizcekelime #ingilizcedersi #ingilizcekonuşma #ingilizcegramer #learnenglish #englishtips #speakenglish #dailyenglish #englishgrammar #ingilizceçeviri`;

const count = (text: string) => (text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;

describe("tiktokCaption", () => {
  it("14 etiketten ilk 5'i kalır, sırası korunur", () => {
    const out = tiktokCaption(CAPTION);
    expect(count(out)).toBe(TIKTOK_MAX_HASHTAGS);
    expect(out.split("\n").at(-1)).toBe(
      "#ingilizce #ingilizceöğreniyorum #ingilizcepratik #günlükingilizce #ingilizcekelime"
    );
  });

  it("metnin geri kalanı ve paragraflar aynen kalır", () => {
    const out = tiktokCaption(CAPTION);
    const body = CAPTION.slice(0, CAPTION.lastIndexOf("\n\n#"));
    expect(out.startsWith(body)).toBe(true);
  });

  it("5 ya da daha az etiketli caption değişmez", () => {
    const short = "Merhaba\n\n#a #b #c";
    expect(tiktokCaption(short)).toBe(short);
  });

  it("aynı etiketin tekrarı (büyük/küçük harf) bir kez sayılır ve tekrar silinir", () => {
    expect(tiktokCaption("#İngilizce #ingilizce #b #c #d #e #f")).toBe("#İngilizce #b #c #d #e");
  });

  it("metin içindeki etiketler de sayılır; boşalan satır boş paragraf bırakmaz", () => {
    const text = "#a ile başla #b\n\n#c #d #e\n\n#f #g\n\nson";
    expect(tiktokCaption(text)).toBe("#a ile başla #b\n\n#c #d #e\n\nson");
  });

  it("etiketsiz caption olduğu gibi kalır", () => {
    expect(tiktokCaption("Sadece metin.")).toBe("Sadece metin.");
  });
});
