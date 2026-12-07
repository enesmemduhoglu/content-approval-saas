import { NextResponse } from "next/server";
import { getClientScopedDb } from "@/lib/client-scoped-db";
import { toDetail } from "@/lib/portal-media";
import { notFound, portalMutationGuard, portalReadGuard, readJson } from "@/lib/portal-route";
import { deleteOwnedObjects } from "@/lib/r2-cleanup";
import { validateCaption } from "@/lib/validation";
import { validateYoutubeTitle } from "@/lib/portal-validation";

type RouteParams = { params: Promise<{ id: string }> };

/** Video detayı: oynatıcı için imzalı video URL'i + kareler. */
export async function GET(request: Request, { params }: RouteParams) {
  const guard = await portalReadGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await params;

  const scoped = getClientScopedDb(guard.session);
  // V13c: arşiv videosu da aynı detay ekranında açılıyor.
  const video = (await scoped.posts.findById(id)) ?? (await scoped.archive.findById(id));
  // Başka müşterinin videosu "yok" ile aynı yanıtı alır: 403 demek, id'nin
  // var olduğunu doğrulamak olurdu.
  if (!video) return notFound();
  return NextResponse.json({ video: await toDetail(video, guard.session.clientId) });
}

/**
 * Caption'ı ve/veya YouTube başlığını elle düzenler (V13c: başlık da). Gövdede
 * hangi alan varsa o yazılır. Üretim sürerken caption 409 — bkz.
 * `posts.updateCaption`; YouTube'a yükleme başladıysa başlık 409.
 */
export async function PATCH(request: Request, { params }: RouteParams) {
  // Kapı sırası: oturum → checkOrigin → hız sınırı (bkz. portal-route.ts).
  const guard = await portalMutationGuard(request, { action: "caption" });
  if (!guard.ok) return guard.response;
  const { id } = await params;

  const body = ((await readJson(request)) ?? {}) as { caption?: unknown; youtubeTitle?: unknown };
  const hasCaption = body.caption !== undefined;
  const hasTitle = body.youtubeTitle !== undefined;
  if (!hasCaption && !hasTitle) {
    return NextResponse.json({ error: "Değiştirilecek alan yok", field: "caption" }, { status: 400 });
  }
  const captionError = hasCaption ? validateCaption(body.caption) : null;
  if (captionError) {
    return NextResponse.json({ error: captionError, field: "caption" }, { status: 400 });
  }
  const title = hasTitle ? validateYoutubeTitle(body.youtubeTitle) : null;
  if (title && !title.ok) {
    return NextResponse.json({ error: title.error, field: title.field }, { status: 400 });
  }

  const scoped = getClientScopedDb(guard.session);
  const current = async () => (await scoped.posts.findById(id)) ?? (await scoped.archive.findById(id));

  if (hasCaption && !(await scoped.posts.updateCaption(id, (body.caption as string).trim()))) {
    const video = await current();
    if (!video) return notFound();
    return NextResponse.json(
      {
        error:
          video.captionStatus === "pending" || video.captionStatus === "generating"
            ? "Caption şu an hazırlanıyor; bitince düzenleyebilirsin"
            : "Bu videonun caption'ı artık değiştirilemez",
        captionStatus: video.captionStatus,
      },
      { status: 409 }
    );
  }
  if (title?.ok && !(await scoped.posts.updateYoutubeTitle(id, title.value))) {
    if (!(await current())) return notFound();
    return NextResponse.json(
      { error: "Video YouTube'a gitti ya da gidiyor; başlık artık değiştirilemez", field: "youtubeTitle" },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true });
}

/**
 * "Kuyruk dışı" videoyu kalıcı siler (çıkarılan ya da reddedilen). Kuyruktaki,
 * yayınlanan/yayınlanmakta olan ve yüklemesi bitmemiş video 409 — koşul
 * `posts.deleteOutside`'da, tek transaction'da.
 */
export async function DELETE(request: Request, { params }: RouteParams) {
  // Kapı sırası: oturum → checkOrigin → hız sınırı (bkz. portal-route.ts).
  const guard = await portalMutationGuard(request, { action: "delete" });
  if (!guard.ok) return guard.response;
  const { id } = await params;

  const scoped = getClientScopedDb(guard.session);
  // V13c: henüz hiçbir platforma gitmemiş arşiv videosu da buradan silinir.
  const deleted = (await scoped.posts.deleteOutside(id)) ?? (await scoped.archive.remove(id));
  if (!deleted) {
    const current = (await scoped.posts.findById(id)) ?? (await scoped.archive.findById(id));
    if (!current) return notFound();
    return NextResponse.json(
      {
        error: "Yalnızca kuyruk dışındaki videolar silinebilir",
        publishStatus: current.publishStatus,
      },
      { status: 409 }
    );
  }

  // DB commit oldu; R2 artık yalnızca çöp. Hata yanıtı değiştirmez: kayıt
  // gitti, kullanıcıya "silinemedi" demek yalan olurdu — kalan nesne loglanır.
  await deleteOwnedObjects(guard.session.clientId, [deleted.videoKey, ...deleted.frameKeys], "portal:delete");
  return NextResponse.json({ ok: true });
}
