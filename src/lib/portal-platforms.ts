import type { ChannelStatus, Platform } from "@prisma/client";
import { PLATFORM_LABEL, platformConfigured, type ChannelPlatform } from "@/lib/channels";
import { MAX_SLOTS } from "@/lib/portal-validation";
import { ALL_DAYS } from "@/lib/queue";
import { youtubeDailyLimit } from "@/lib/youtube";
import { TIKTOK_PENDING_SHARE_LIMIT } from "@/lib/tiktok";

/**
 * V13b — Ayarlar'daki "Platformlar" kartının verisi. Saf; route ve sayfa aynı
 * şekli kullansın diye tek yerde. Token ya da hesap kimliği dışarı çıkmaz,
 * yalnızca görünen ad.
 */
export type PlatformView = {
  platform: ChannelPlatform;
  label: string;
  /** Sağlayıcı env'i tanımlı mı — değilse kart "yakında" der, bağla düğmesi yok. */
  configured: boolean;
  /** Bu sürümde portaldan bağlanabiliyor mu (V13d'den beri ikisi de). */
  connectable: boolean;
  status: ChannelStatus | null;
  displayName: string | null;
  /** ISO hafta günleri; boş = kapalı. Satır hiç yoksa her gün önerilir. */
  days: number[];
  slots: string[];
  maxSlots: number;
};

/**
 * YouTube: proje kotası (tüm müşteriler). TikTok: 24 saatte en fazla 5
 * bekleyen taslak — daha fazla saat seçtirmek her gün boş slot demekti.
 */
export function platformLimits(): { youtube: number; tiktok: number } {
  return {
    youtube: Math.min(youtubeDailyLimit(), MAX_SLOTS),
    tiktok: Math.min(TIKTOK_PENDING_SHARE_LIMIT, MAX_SLOTS),
  };
}

export function toPlatformViews(data: {
  schedules: { platform: Platform; days: number[]; slots: string[] }[];
  channels: { platform: Platform; status: ChannelStatus; displayName: string | null }[];
}): PlatformView[] {
  const limits = platformLimits();
  return (["youtube", "tiktok"] as const).map((platform) => {
    const schedule = data.schedules.find((s) => s.platform === platform);
    const channel = data.channels.find((c) => c.platform === platform);
    return {
      platform,
      label: PLATFORM_LABEL[platform],
      configured: platformConfigured(platform),
      connectable: true,
      status: channel?.status ?? null,
      displayName: channel?.status === "connected" ? (channel.displayName ?? null) : null,
      days: schedule?.days ?? [...ALL_DAYS],
      slots: schedule?.slots ?? [],
      maxSlots: limits[platform],
    };
  });
}
