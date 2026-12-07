import type { ChannelStatus, Platform } from "@prisma/client";
import { PLATFORM_LABEL, platformConfigured, type ChannelPlatform } from "@/lib/channels";
import { MAX_SLOTS } from "@/lib/portal-validation";
import { ALL_DAYS } from "@/lib/queue";
import { youtubeDailyLimit } from "@/lib/youtube";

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
  /** Bu sürümde portaldan bağlanabiliyor mu (TikTok V13d'de). */
  connectable: boolean;
  status: ChannelStatus | null;
  displayName: string | null;
  /** ISO hafta günleri; boş = kapalı. Satır hiç yoksa her gün önerilir. */
  days: number[];
  slots: string[];
  maxSlots: number;
};

export function platformLimits(): { youtube: number; tiktok: number } {
  return { youtube: Math.min(youtubeDailyLimit(), MAX_SLOTS), tiktok: MAX_SLOTS };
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
      connectable: platform === "youtube",
      status: channel?.status ?? null,
      displayName: channel?.status === "connected" ? (channel.displayName ?? null) : null,
      days: schedule?.days ?? [...ALL_DAYS],
      slots: schedule?.slots ?? [],
      maxSlots: limits[platform],
    };
  });
}
