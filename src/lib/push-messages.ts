import { captionHead, runwayLowTitle, type DigestRunway, type SlotEmptyReason } from "@/lib/email-queue";
import type { PushPayload } from "@/lib/push";

/**
 * V7c — olay başına bildirim metinleri (V7-pwa §6.1 tablosu). Saf: kancalar
 * (`publish-post`, tick, `queue-digest`) yalnızca veriyi verir, metin burada.
 * E-posta metinleriyle aynı dil ama kısa: kilit ekranında iki satır görünür.
 *
 * Payload'a sır, token ya da imzalı URL girmez: caption'ın ilk satırı, saat
 * ve `safeReason`'dan geçmiş hata metni. Linkler portal içi yol ya da
 * Instagram permalink'i (`push.ts > safePushUrl` ikinci kez süzer).
 */

function formatTime(at: Date, timeZone: string): string {
  return at.toLocaleTimeString("tr-TR", { timeZone, hour: "2-digit", minute: "2-digit" });
}

export function publishedPush(input: {
  caption: string;
  igPermalink: string | null;
  isAd?: boolean;
}): PushPayload {
  return {
    title: input.isAd ? "Reklam görselin yayınlandı" : "Videon yayınlandı",
    body: captionHead(input.caption, 90) || "Instagram'da görmek için dokun.",
    // Permalink yoksa (Instagram döndürmediyse) geçmiş sayfası.
    url: input.igPermalink ?? "/portal/gecmis",
    tag: "yayin-sonucu",
  };
}

/** `reason` çağıranda `safeReason`'dan geçmiş olmalı (imzalı URL/token ayıklanmış). */
export function failedPush(input: {
  postId: string;
  reason: string | null;
  isAd?: boolean;
}): PushPayload {
  return {
    title: input.isAd ? "Reklam görseli yayınlanamadı" : "Video yayınlanamadı",
    body: input.reason ? `Neden: ${input.reason}` : "Ayrıntı için dokun.",
    // Reklamın detay sayfası yok; hata kartı ve "tekrar dene" havuz ekranında.
    url: input.isAd ? "/portal/reklamlar" : `/portal/video/${encodeURIComponent(input.postId)}`,
    tag: "yayin-sonucu",
  };
}

/** V13 — YouTube/TikTok bağlantısı koptu; geçişte BİR kez gider (bkz. `channels.ts`). */
export function channelRevokedPush(platformLabel: string): PushPayload {
  return {
    title: `${platformLabel} bağlantısı koptu`,
    body: "Videolar harcanmadı; Ayarlar'dan yeniden bağlayınca kaldığı yerden sürer.",
    url: "/portal/ayarlar",
    tag: "kanal-baglantisi",
  };
}

/**
 * V13d — video TikTok gelen kutusuna taslak olarak düştü. TikTok'un taslak
 * ucu açıklama metni ALMIYOR: bildirim müşteriyi açıklamayı kopyalayacağı
 * video detayına götürür, oradan TikTok'a geçer.
 */
export function tiktokDraftPush(input: { postId: string; caption: string }): PushPayload {
  const head = captionHead(input.caption, 70);
  return {
    title: "TikTok'ta taslağın hazır",
    body: head
      ? `"${head}" — açıklamayı kopyalamak için dokun, sonra TikTok'taki bildirimden paylaş.`
      : "Açıklamayı kopyalamak için dokun, sonra TikTok'taki bildirimden paylaş.",
    url: `/portal/video/${encodeURIComponent(input.postId)}`,
    tag: "tiktok-taslak",
  };
}

/** V12 — son reklam yayınlandı; tetik ve tekillik tick'te (bkz. `renderAdPoolEmpty`). */
export function adPoolEmptyPush(): PushPayload {
  return {
    title: "Reklam havuzun boşaldı",
    body: "Son reklam görseli de yayınlandı. Videolar devam ediyor; yeni görsel yükleyebilirsin.",
    url: "/portal/reklamlar",
    tag: "reklam-havuzu",
  };
}

export function slotEmptyPush(input: {
  slotAt: Date;
  timezone: string;
  reason: SlotEmptyReason;
}): PushPayload {
  const at = formatTime(input.slotAt, input.timezone);
  if (input.reason === "blocked") {
    return {
      title: "Yayın yapılamadı: Instagram bağlantısı",
      body: `${at} yayını yapılamadı. Videoların kuyrukta yerinde duruyor.`,
      url: "/portal",
      tag: "slot-bos",
    };
  }
  return {
    title: "Kuyrukta video kalmadı",
    body: `${at} yayını için video yoktu. Yeni video yükleyebilirsin.`,
    url: "/portal",
    tag: "slot-bos",
  };
}

export function digestPush(input: {
  timezone: string;
  upcoming: { slotAt: Date; caption: string }[];
  runwayLow?: DigestRunway | null;
}): PushPayload | null {
  // Kuyruk bitiyorsa bildirim onu söyler: kilit ekranındaki iki satırın en
  // işe yarar kullanımı "video yükle" (yarının videosu e-postada).
  if (input.runwayLow) {
    const empty = input.runwayLow.emptyFrom;
    const day = empty.toLocaleDateString("tr-TR", { timeZone: input.timezone, weekday: "long" });
    return {
      title: runwayLowTitle(input.runwayLow),
      body: `Yeni video yüklemezsen ${day} ${formatTime(empty, input.timezone)} yayını boş geçer.`,
      url: "/portal/yukle",
      tag: "gunluk-ozet",
    };
  }
  const [first] = input.upcoming;
  if (first) {
    const more = input.upcoming.length - 1;
    return {
      title: `Yarın ${formatTime(first.slotAt, input.timezone)}'da yayınlanacak`,
      body:
        (captionHead(first.caption, 80) || "Sıradaki video") +
        (more > 0 ? ` (+${more} video daha)` : ""),
      url: "/portal",
      tag: "gunluk-ozet",
    };
  }
  return null;
}
