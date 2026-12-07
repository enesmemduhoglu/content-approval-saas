import type { ChannelStatus, Platform } from "@prisma/client";
import { platformConfigured, type ChannelPlatform } from "@/lib/channels";
import { zonedTimeToUtc } from "@/lib/queue";
import { dayKey } from "@/lib/retention-rules";
import { YOUTUBE_QUOTA_TIMEZONE } from "@/lib/youtube";

/**
 * V13b — hangi YouTube/TikTok takviminin GERÇEKTEN çalıştığı. Tick (slot
 * üretimi) ve uyandırma senkronu (`queue-wake.ts`) aynı cevabı vermeli:
 * biri slot görüp öteki uyandırma kurmazsa slot kaçar, tersi Neon'u boşuna
 * uyandırır (K32).
 *
 * Çalışan = en az bir gün ve bir saat seçili + hesap bağlı + sağlayıcı
 * env'i tanımlı. Boş gün listesi "kapalı" demek — `queue.ts` boş listeyi
 * "her gün" okuduğu için buradan geçmeyen takvim tick'e HİÇ ulaşmamalı. Bağlı
 * değilken slot hiç üretilmez — "bağlı değil" diye her slotta satır yazmak
 * hem gürültü hem uyandırma olurdu; kopma bildirimi geçişte bir kez gider.
 */
export type ActiveSchedule = {
  platform: ChannelPlatform;
  days: number[];
  slots: string[];
  connectedAt: Date | null;
};

export function activePlatformSchedules(client: {
  platformSchedules: { platform: Platform; days: number[]; slots: string[] }[];
  channels: { platform: Platform; status: ChannelStatus; connectedAt?: Date }[];
}): ActiveSchedule[] {
  const out: ActiveSchedule[] = [];
  for (const schedule of client.platformSchedules) {
    if (schedule.platform === "instagram" || schedule.days.length === 0 || schedule.slots.length === 0) {
      continue;
    }
    const platform = schedule.platform as ChannelPlatform;
    if (!platformConfigured(platform)) continue;
    const channel = client.channels.find((c) => c.platform === platform);
    if (channel?.status !== "connected") continue;
    out.push({
      platform,
      days: schedule.days,
      slots: schedule.slots,
      connectedAt: channel.connectedAt ?? null,
    });
  }
  return out;
}

/** YouTube kotasının içinde bulunulan günü (Pasifik saatiyle) — `[from, to)`. */
export function youtubeQuotaWindow(now: Date): { from: Date; to: Date } {
  const [year, month, day] = dayKey(now, YOUTUBE_QUOTA_TIMEZONE).split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    from: zonedTimeToUtc({ year, month, day, hour: 0, minute: 0 }, YOUTUBE_QUOTA_TIMEZONE),
    to: zonedTimeToUtc(
      { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0 },
      YOUTUBE_QUOTA_TIMEZONE
    ),
  };
}
