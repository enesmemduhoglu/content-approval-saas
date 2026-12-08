import { NextResponse } from "next/server";
import { PLATFORM_LABEL, connectablePlatform, platformConfigured, startConnect } from "@/lib/channels";
import { portalMutationGuard } from "@/lib/portal-route";

type RouteParams = { params: Promise<{ platform: string }> };

/**
 * V13b — YouTube (V13d'den beri TikTok) bağlamayı başlatır ve sağlayıcının onay adresini döner;
 * tarayıcı oraya kendisi gider. GET + 302 değil POST: bağlamayı başlatmak
 * bir yan etki (`OAuthState` satırı), kapı sırası CSRF ve hız sınırıyla
 * birlikte uygulanabilsin (portal-route.ts).
 */
export async function POST(request: Request, { params }: RouteParams) {
  const guard = await portalMutationGuard(request, { action: "channel-connect", max: 10 });
  if (!guard.ok) return guard.response;
  const platform = connectablePlatform((await params).platform);
  if (!platform) {
    return NextResponse.json({ error: "Bu platform henüz bağlanamıyor", field: "platform" }, { status: 400 });
  }
  if (!platformConfigured(platform)) {
    return NextResponse.json({ error: `${PLATFORM_LABEL[platform]} bağlantısı henüz açılmadı` }, { status: 503 });
  }
  const url = await startConnect(guard.session.clientId, platform);
  return NextResponse.json({ url });
}
