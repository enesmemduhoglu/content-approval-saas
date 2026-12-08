import { describe, expect, it } from "vitest";
import { tiktokDraftPush } from "@/lib/push-messages";
import { publicationLabel } from "@/lib/portal-format";

// V13d — TikTok taslağı açıklamasız geliyor: bildirim müşteriyi kopyalama
// ekranına (video detayı) götürmeli, Instagram permalink'ine değil.
describe("tiktokDraftPush", () => {
  it("video detayına götürür, caption'ın ilk satırını kısaltarak gösterir", () => {
    const push = tiktokDraftPush({ postId: "p 1", caption: "\"Sana imreniyorum.\" cümlesi\n#ingilizce" });
    expect(push).toMatchObject({ title: "TikTok'ta taslağın hazır", url: "/portal/video/p%201", tag: "tiktok-taslak" });
    expect(push.body).toContain("Sana imreniyorum.");
    expect(push.body).not.toContain("#ingilizce");
  });

  it("caption boşsa yine ne yapılacağını söyler", () => {
    expect(tiktokDraftPush({ postId: "p", caption: "" }).body).toContain("kopyala");
  });
});

// TikTok'ta "gönderildi" = taslak gelen kutusunda; paylaşmak müşterinin işi.
describe("publicationLabel", () => {
  it("TikTok'ta yayınlandı değil taslak gönderildi der", () => {
    expect(publicationLabel("published", null, "tiktok")).toBe("Taslak gönderildi");
    expect(publicationLabel("published", null)).toBe("Yayınlandı");
  });
});
