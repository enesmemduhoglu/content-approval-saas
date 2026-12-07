import { NextResponse } from "next/server";
import { disconnectChannel, type ChannelPlatform } from "@/lib/channels";
import { portalMutationGuard } from "@/lib/portal-route";
import { syncQueueWakes } from "@/lib/queue-wake";

type RouteParams = { params: Promise<{ platform: string }> };

const PLATFORMS: ChannelPlatform[] = ["youtube", "tiktok"];

/** V13b — müşteri bağlantıyı keser; o platformun uyandırmaları da kalkar. */
export async function DELETE(request: Request, { params }: RouteParams) {
  const guard = await portalMutationGuard(request, { action: "channel-disconnect", max: 10 });
  if (!guard.ok) return guard.response;
  const platform = (await params).platform as ChannelPlatform;
  if (!PLATFORMS.includes(platform)) {
    return NextResponse.json({ error: "Bilinmeyen platform", field: "platform" }, { status: 400 });
  }
  // Kapsam: yalnızca oturumdaki müşterinin satırı (`clientId` oturumdan).
  if (!(await disconnectChannel(guard.session.clientId, platform))) {
    return NextResponse.json({ error: "Bağlı hesap yok" }, { status: 404 });
  }
  const wakes = await syncQueueWakes();
  if (wakes.failed > 0 || wakes.skipped) console.error("[portal:channels] uyandırmalar eşitlenemedi:", wakes);
  return NextResponse.json({ ok: true });
}
