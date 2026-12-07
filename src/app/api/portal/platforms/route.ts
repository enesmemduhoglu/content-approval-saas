import { NextResponse } from "next/server";
import { getClientScopedDb } from "@/lib/client-scoped-db";
import { platformLimits, toPlatformViews } from "@/lib/portal-platforms";
import { portalMutationGuard, portalReadGuard, readJson } from "@/lib/portal-route";
import { validatePlatformSchedule } from "@/lib/portal-validation";
import { syncQueueWakes } from "@/lib/queue-wake";

/**
 * V13b — YouTube/TikTok saatleri ve bağlantı durumu. Yayın ayarlarından
 * (`/api/portal/settings`) AYRI uç — V12 reklam ayarlarıyla aynı gerekçe:
 * önbellekteki eski PWA'nın Ayarlar formu bu alanları bilmiyor; ortak bir
 * PUT onları ya sıfırlar ya her alanı "gelmediyse koru" diye dallandırırdı.
 * Günler ortak (`PublishSettings.days`, kullanıcı kararı).
 */
export async function GET(request: Request) {
  const guard = await portalReadGuard(request);
  if (!guard.ok) return guard.response;
  const data = await getClientScopedDb(guard.session).platforms.list();
  return NextResponse.json({ platforms: toPlatformViews(data) });
}

export async function PUT(request: Request) {
  // Kapı sırası: oturum → checkOrigin → hız sınırı (bkz. portal-route.ts).
  const guard = await portalMutationGuard(request, { action: "platforms" });
  if (!guard.ok) return guard.response;
  const parsed = validatePlatformSchedule(await readJson(request), platformLimits());
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error, field: parsed.field }, { status: 400 });
  }
  const scoped = getClientScopedDb(guard.session);
  await scoped.platforms.upsert(parsed.value);
  // Yeni saatler kurulmazsa ilk slot günlük senkrona kadar kaçar (K32).
  const wakes = await syncQueueWakes();
  if (wakes.failed > 0 || wakes.skipped) console.error("[portal:platforms] uyandırmalar kurulamadı:", wakes);
  return NextResponse.json({ platforms: toPlatformViews(await scoped.platforms.list()) });
}
