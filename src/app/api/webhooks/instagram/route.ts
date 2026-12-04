import { NextResponse } from "next/server";
import { secretsMatch } from "@/lib/api-key";
import { summarizeWebhook, verifyMetaSignature } from "@/lib/instagram-webhook";

/**
 * Instagram webhook ucu — Meta gelen DM, hikâye cevabı ve yorumları buraya
 * POST'lar. Şimdilik yalnızca doğrular ve özet loglar; cevap gönderme yok.
 *
 * ─── Neden auth()/checkOrigin/rate limit yok ────────────────────────────────
 * Çağıran tarayıcı değil Meta'nın sunucusu: çerez yok, Origin yok. Kimliğin
 * yerini imza tutuyor (`X-Hub-Signature-256`, uygulama sırrıyla HMAC). İmzasız
 * istek tek bir HMAC'tan sonra düşer; arkasında DB ya da dış çağrı yok, yani
 * hız sınırının koruyacağı pahalı bir iş de yok — eklemek her olaya bir Redis
 * gidiş-dönüşü ekler.
 *
 * ─── Env boşsa uç kapalı ────────────────────────────────────────────────────
 * `CRON_SECRET` deseni: sır tanımlı değilse imzayı doğrulamanın yolu yok, istek
 * kabul edilmez. Sessizce 200 dönmek Meta'ya "teslim edildi" dedirtir ve
 * kurulum hatası hiç görünmez olur.
 *
 * ─── Neden hızlı 200 ────────────────────────────────────────────────────────
 * Meta yavaş ya da 2xx dışı yanıtları yeniden dener, uzun süre başarısız olan
 * aboneliği devre dışı bırakabilir. İş (ileride: cevap gönderme) yanıtı
 * geciktirmeyecek kadar küçük tutulmalı.
 */

export const dynamic = "force-dynamic";

/** Abonelik doğrulaması: Meta panelde URL kaydedilirken bir kez çağırır. */
export async function GET(request: Request) {
  const expected = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
  if (!expected) {
    console.error("[ig-webhook] INSTAGRAM_WEBHOOK_VERIFY_TOKEN tanımlı değil — doğrulama reddedildi");
    return new NextResponse("Yetkisiz", { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");

  if (mode !== "subscribe" || !token || !challenge || !secretsMatch(token, expected)) {
    return new NextResponse("Yetkisiz", { status: 403 });
  }
  // Meta challenge'ı düz metin olarak geri bekliyor; JSON sarmalı doğrulamayı düşürür.
  return new NextResponse(challenge, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: Request) {
  const secret = process.env.INSTAGRAM_APP_SECRET;
  if (!secret) {
    console.error("[ig-webhook] INSTAGRAM_APP_SECRET tanımlı değil — olay reddedildi");
    return new NextResponse("Yetkisiz", { status: 401 });
  }

  // İmza ham gövde üzerinden; JSON'a çevirmeden önce okunmalı.
  const rawBody = await request.text();
  if (!verifyMetaSignature(rawBody, request.headers.get("x-hub-signature-256"), secret)) {
    return new NextResponse("Yetkisiz", { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new NextResponse("Geçersiz gövde", { status: 400 });
  }

  // Bu adımın tek amacı gerçek olayların geldiğini Vercel loglarında görmek.
  // Özet metin ve gönderen kimliği taşımaz (bkz. summarizeWebhook).
  const events = summarizeWebhook(payload);
  const object =
    typeof payload === "object" && payload !== null && "object" in payload
      ? String((payload as { object: unknown }).object)
      : "?";
  console.info("[ig-webhook] olay alındı", JSON.stringify({ object, events }));

  return new NextResponse("EVENT_RECEIVED", { status: 200 });
}
