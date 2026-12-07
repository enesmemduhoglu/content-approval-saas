import { getClientScopedDb } from "@/lib/client-scoped-db";
import { requirePortalSession } from "@/lib/portal-page";
import { r2Configured } from "@/lib/storage-r2";
import { archiveVideosLeft, averagePostBytes } from "@/lib/storage-usage";
import { PortalShell } from "@/components/portal/portal-shell";
import { UploadForm } from "@/components/portal/upload-form";

export const dynamic = "force-dynamic";

/**
 * V13c — arşive kabaca kaç video sığar. Okunamazsa `null`: not gösterilmez,
 * yükleme ucu tavanı yine kendisi uygular (bu sayı yalnızca bilgi).
 */
async function archiveRoom(scoped: ReturnType<typeof getClientScopedDb>): Promise<number | null> {
  if (!r2Configured()) return null;
  try {
    const usage = await scoped.storage.usage();
    return archiveVideosLeft(usage.totalBytes, averagePostBytes(usage));
  } catch {
    return null;
  }
}

export default async function PortalUploadPage({
  searchParams,
}: {
  searchParams: Promise<{ hedef?: string }>;
}) {
  const session = await requirePortalSession();
  const { hedef } = await searchParams;
  // Beklenmez: söz istemciye gider, not hazır olunca akar (upload-form.tsx).
  const room = archiveRoom(getClientScopedDb(session));
  return (
    <PortalShell
      title="Yükle"
      // K24: kırpma/renk düzeltmesi yok — kullanıcı videoyu telefonunda hazırlıyor.
      lead="Videoyu telefonunda hazırla (kırpma, renk), buradan yükle. Video olduğu gibi yayınlanır."
    >
      <UploadForm initialDestination={hedef === "arsiv" ? "archive" : "queue"} archiveRoom={room} />
    </PortalShell>
  );
}
