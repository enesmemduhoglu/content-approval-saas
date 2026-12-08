import { Suspense } from "react";
import type { ClientSession } from "@/lib/client-auth";
import { getClientScopedDb } from "@/lib/client-scoped-db";
import { requirePortalSession } from "@/lib/portal-page";
import { PUBLISH_SETTINGS_DEFAULTS, toSettingsView } from "@/lib/portal-settings";
import { r2Configured } from "@/lib/storage-r2";
import { storageView } from "@/lib/storage-usage";
import { PortalShell } from "@/components/portal/portal-shell";
import { SettingsForm } from "@/components/portal/settings-form";
import { StorageCard } from "@/components/portal/storage-card";
import { LogoutButton } from "@/components/portal/logout-button";
import { PlatformsCard, type ConnectNotice } from "@/components/portal/platforms-card";
import { toPlatformViews } from "@/lib/portal-platforms";

const NOTICES: ConnectNotice[] = ["bagli", "iptal", "hata", "gecersiz", "hesap", "izin"];

export const dynamic = "force-dynamic";

/** R2 listesi ayrı bekler: ayar formu onu beklemeden çizilir. */
async function StorageUsage({ session }: { session: ClientSession }) {
  try {
    const usage = await getClientScopedDb(session).storage.usage();
    return <StorageCard state={{ kind: "ready", view: storageView(usage) }} />;
  } catch (error) {
    console.error("[portal:ayarlar] depolama okunamadı:", (error as Error).message);
    return <StorageCard state={{ kind: "failed" }} />;
  }
}

export default async function PortalSettingsPage({
  searchParams,
}: {
  searchParams?: Promise<{ durum?: string; kanal?: string }>;
}) {
  const session = await requirePortalSession();
  const scoped = getClientScopedDb(session);
  const [client, settings, platforms] = await Promise.all([
    scoped.client.get(),
    scoped.settings.get(),
    scoped.platforms.list(),
  ]);
  // V13b: sağlayıcı dönüşünün sonucu (`/api/channels/[platform]/callback`).
  const query = await searchParams;
  const notice = NOTICES.find((n) => n === query?.durum) ?? null;
  const noticePlatform = query?.kanal === "tiktok" ? "tiktok" : "youtube";

  return (
    <PortalShell title="Ayarlar" className="p-page--settings">
      {!settings && (
        <p className="p-note p-note--warn">
          Ayarlar henüz kaydedilmedi. Kaydettiğin anda kuyruk yayına başlar.
        </p>
      )}
      <SettingsForm
        initial={settings ? toSettingsView(settings) : PUBLISH_SETTINGS_DEFAULTS}
        defaultNotifyEmail={client?.email ?? null}
      />
      <PlatformsCard initial={toPlatformViews(platforms)} notice={notice} noticePlatform={noticePlatform} />
      {r2Configured() && (
        <Suspense fallback={<StorageCard state={{ kind: "loading" }} />}>
          <StorageUsage session={session} />
        </Suspense>
      )}
      <LogoutButton />
    </PortalShell>
  );
}
