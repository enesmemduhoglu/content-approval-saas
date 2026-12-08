import { NextResponse } from "next/server";
import {
  completeTiktokConnect,
  completeYoutubeConnect,
  connectablePlatform,
  consumeState,
  notifyConnected,
} from "@/lib/channels";
import { getClientSession } from "@/lib/client-auth";
import { appUrl } from "@/lib/qstash";
import { syncQueueWakes } from "@/lib/queue-wake";
import { TikTokError } from "@/lib/tiktok";
import { YouTubeError } from "@/lib/youtube";

type RouteParams = { params: Promise<{ platform: string }> };

/**
 * V13b — sağlayıcıdan (Google; V13d'den beri TikTok da) dönüş. `/api/portal` DIŞINDA ve oturum
 * ZORUNLU DEĞİL: iOS'ta ana ekrandan açılan portal Google'a giderken ayrı
 * bir sayfa açıyor, dönüş oturum çerezinin olmadığı kavanoza düşebiliyor.
 *
 * Kimlik `state`ten gelir (bkz. `channels.ts`): oturumlu bir istekle
 * üretilmiş, tek kullanımlık, 10 dakikalık, hash'i saklanan değer. IDOR
 * istisnası DEĞİL — yazılan tek satır `state`in sahibi olan müşterinin.
 * Oturum çerezi gelmişse ve başka bir müşteriyi gösteriyorsa reddedilir.
 * `checkOrigin` yok: istek Google'dan yönlendirme, Origin taşımaz.
 *
 * Sonuç her zaman Ayarlar'a yönlendirme; ekran `durum` parametresini okur.
 */
export async function GET(request: Request, { params }: RouteParams) {
  const url = new URL(request.url);
  const base = appUrl() ?? url.origin;
  const platform = connectablePlatform((await params).platform);
  const back = (durum: string) =>
    NextResponse.redirect(`${base}/portal/ayarlar?kanal=${platform ?? "youtube"}&durum=${durum}`, 303);

  const state = url.searchParams.get("state");
  if (!platform || !state) return back("gecersiz");

  const consumed = await consumeState(state, platform);
  if (!consumed) return back("gecersiz");
  // Kullanıcı Google ekranında vazgeçti: state yine tüketildi, tekrar kullanılamaz.
  if (url.searchParams.get("error")) return back("iptal");
  const code = url.searchParams.get("code");
  if (!code) return back("gecersiz");

  const session = await getClientSession(request);
  if (session && session.clientId !== consumed.clientId) return back("hesap");

  try {
    const { displayName } =
      platform === "youtube"
        ? await completeYoutubeConnect({ clientId: consumed.clientId, code, verifier: consumed.verifier })
        : await completeTiktokConnect({ clientId: consumed.clientId, code });
    await notifyConnected(consumed.clientId, platform, displayName);
  } catch (error) {
    // Sağlayıcı hata metinleri sırsız (yalnız durum + kod); başka hata türünün metni loga girmez.
    const known = error instanceof YouTubeError || error instanceof TikTokError;
    console.error("[channels:callback] bağlanamadı:", known ? error.message : (error as Error).name);
    // TikTok'ta kapsamlar tek tek kapatılabiliyor: `video.upload` verilmediyse
    // müşteriye "izin eksik" denir ki neyi açması gerektiğini bilsin.
    if (error instanceof TikTokError && error.kind === "permanent") return back("izin");
    return back("hata");
  }
  const wakes = await syncQueueWakes();
  if (wakes.failed > 0 || wakes.skipped) console.error("[channels:callback] uyandırmalar eşitlenemedi:", wakes);
  return back("bagli");
}
