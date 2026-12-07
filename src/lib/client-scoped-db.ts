import type { Prisma, PublishSettings } from "@prisma/client";
import { db } from "@/lib/db";
import type { ClientSession } from "@/lib/client-auth";
import {
  adImageKey,
  clientStoragePrefix,
  prefixUsage,
  videoKey,
  type PrefixUsage,
} from "@/lib/storage-r2";
import { planMove, positionAtEnd, type MoveTarget } from "@/lib/portal-order";
import { POSITION_STEP, renumberPositions } from "@/lib/queue";
import { compareAds } from "@/lib/ads";
import type {
  AdSettingsInput,
  PlatformScheduleInput,
  PublishSettingsInput,
  UploadTarget,
} from "@/lib/portal-validation";
import { instagramHealth, type InstagramHealth } from "@/lib/portal-instagram";

/**
 * Video kuyruğu (V3) — müşteri portalının veri katmanı. `getScopedDb`'nin
 * müşteri kapsamlı eşi (README §5 "Güvenlik kuralı").
 *
 * Portal route'ları ve sayfaları ham `db.*` ÇAĞIRMAZ; her sorgu buradan geçer
 * ve buradaki her `where` iki filtreyi taşır:
 *   • `clientId` — oturumdan gelir, istekten DEĞİL. A müşterisinin kullanıcısı
 *     B'nin post id'sini bilse bile satır eşleşmez, 404 döner.
 *   • `source: "portal"` — müşterinin portalı yalnızca kendi yüklediği
 *     videoları yönetir. Ajansın aynı müşteri için hazırladığı postlar (onay
 *     linki akışı) bu yüzeyden görünmez ve değiştirilemez; onların yetki
 *     modeli ayrı (token + ajans oturumu).
 *   • `isAd` (V12) — video metotları reklamı, reklam metotları videoyu görmez.
 *     Reklamın `queuePosition`ı hep null; ayrım olmasa her reklam "kuyruk
 *     dışı video" listesine düşer, video yollarıyla silinip taşınabilirdi.
 *
 * Karar değiştiren her yol koşullu `updateMany` kullanır; `false`/`0` dönüşü
 * route'ta 409'a çevrilir (CLAUDE.md yarış koruması).
 */

export const PORTAL_VIDEO_SELECT = {
  id: true,
  caption: true,
  status: true,
  rejectionReason: true,
  captionStatus: true,
  captionError: true,
  publishStatus: true,
  publishError: true,
  igPermalink: true,
  publishedAt: true,
  slotAt: true,
  queuePosition: true,
  videoKey: true,
  frameKeys: true,
  outsideAt: true,
  createdAt: true,
  updatedAt: true,
  // V13b — YouTube/TikTok tarafı: detayda platform satırları, başlık.
  youtubeTitle: true,
  // V13c — saklama sayacı arşiv videosunu ayrı hesaplıyor (TikTok'u bekler).
  isArchive: true,
  publications: {
    select: { platform: true, status: true, publishedAt: true, externalId: true, updatedAt: true },
    orderBy: { platform: "asc" },
  },
} satisfies Prisma.PostSelect;

export type PortalVideo = Prisma.PostGetPayload<{ select: typeof PORTAL_VIDEO_SELECT }>;

/**
 * Yayınlanmış (ya da zaten canlıda olduğu için atlanmış) video kuyrukta değil,
 * geçmiştedir. Kuyruk, taşıma ve kuyruk-dışı listeleri aynı tanımı kullansın
 * diye tek yerde.
 */
const NOT_DONE = { notIn: ["published" as const, "duplicate" as const] };
/** Müşterinin dokunabileceği yayın durumları — `publishing` kilitliyken hiçbir şey değişmez. */
const EDITABLE_PUBLISH = { in: ["idle" as const, "failed" as const] };

/**
 * Kalıcı silinebilen video: kuyruk dışı (çıkarılmış ya da reddedilmiş), yüklemesi
 * bitmiş ve yayın tarafı dokunulabilir durumda. `draft` yükleme akışının malı
 * (temizliği `draft-cleanup`); `publishing`/`published` asla silinmez — biri şu
 * an Instagram'a gidiyor, öteki canlıda ve geçmişte iz olarak kalmalı.
 */
export const DELETABLE_OUTSIDE = {
  // V12: reklamın `queuePosition`ı da null — bu tanım "kuyruk dışı VİDEO".
  isAd: false,
  // V13: arşiv videosunun da `queuePosition`ı null ama o kuyruk dışı değil;
  // 3 günlük silmeye düşmemeli. YouTube/TikTok'a gitmiş (ya da yolda olan)
  // video da silinmez — oradaki yayının izi bu satır.
  isArchive: false,
  publications: { none: {} },
  queuePosition: null,
  status: { in: ["pending" as const, "approved" as const, "rejected" as const] },
  publishStatus: EDITABLE_PUBLISH,
} satisfies Prisma.PostWhereInput;

/** Transaction'ı geri sardırmak için; dışarı sızmaz (`deleteOutsideVideo` yakalar). */
class DeleteRaceLostError extends Error {}

/**
 * "Kuyruk dışı" portal videosunu kalıcı siler. Portalın "Sil" düğmesi
 * (`posts.deleteOutside`) ve V9'un 3 günlük temizliği (`media-retention.ts`)
 * aynı yolu kullanır — çocuk satırların sırası ve yarış koruması tek yerde.
 * Silme sırası `scripts/portal-video-temizligi.mjs` ile aynı: şemada cascade
 * yok, çocuk satırlar önce gider. `SlotRun` silinmez, yalnızca post bağı
 * kopar — satır "bu slot işlendi" kaydı; silinirse tick geçmiş slotu yeniden
 * koşar.
 *
 * Önce okuma yalnızca R2 anahtarlarını almak için; karar son `deleteMany`'nin
 * koşulunda (CLAUDE.md yarış koruması). Arada durum değiştiyse (ör. müşteri
 * başka sekmeden sona attı ya da temizlik koşarken videoyu geri aldı) sayaç 1
 * değildir, throw transaction'ı geri sarar ve çocuk satırlar da yerinde kalır.
 *
 * `extra` çağıranın ek koşulu (temizlikte "süresi dolmuş"): okumada da son
 * silmede de uygulanır. `null` = silinmedi. Başarıda R2'den silinecek
 * anahtarlar döner — R2 transaction'ın parçası olamaz, commit'ten SONRA silinir.
 */
export async function deleteOutsideVideo(
  id: string,
  clientId: string,
  extra: Prisma.PostWhereInput = {}
): Promise<{ videoKey: string | null; frameKeys: string[] } | null> {
  const where = { id, clientId, source: "portal" as const, ...DELETABLE_OUTSIDE, ...extra };
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.post.findFirst({ where, select: { videoKey: true, frameKeys: true } });
      if (!row) return null;
      await tx.slotRun.updateMany({ where: { postId: id, clientId }, data: { postId: null } });
      await tx.postRevision.deleteMany({ where: { postId: id } });
      await tx.approvalAudit.deleteMany({ where: { postId: id } });
      await tx.postImage.deleteMany({ where: { postId: id } });
      await tx.approvalLink.deleteMany({ where: { postId: id } });
      const result = await tx.post.deleteMany({ where });
      if (result.count !== 1) throw new DeleteRaceLostError();
      return row;
    });
  } catch (error) {
    if (error instanceof DeleteRaceLostError) return null;
    // P2003: yarışan bir karar (ör. red) araya çocuk satır (audit) soktu
    // ve FK silmeyi durdurdu. Post yerinde; çağıran bunu "silinmedi" sayar.
    if ((error as { code?: string }).code === "P2003") return null;
    throw error;
  }
}

/** Bu süreden eski `captionStatus = pending` takılmış sayılır (bkz. `requestRegenerate`). */
export const STUCK_PENDING_MS = 10 * 60 * 1000;

/**
 * `requestRegenerate`in takılı-pending dalının JS ikizi — portal "Yeniden üret"
 * düğmesini bununla açar. İkisi ayrışırsa ya kullanıcı 409 alacağı bir düğme
 * görür ya da sunucunun kurtarabildiği videoda düğme hiç çıkmaz (yüklemedeki
 * QStash çağrısı düşünce video sonsuza kadar "hazırlanıyor"da kalıyordu).
 * `generating` bilerek yok: sunucu da onu kabul etmiyor.
 */
export function isCaptionStuck(
  row: { captionStatus: string | null; updatedAt: Date },
  now: Date = new Date()
): boolean {
  return row.captionStatus === "pending" && row.updatedAt.getTime() < now.getTime() - STUCK_PENDING_MS;
}

/**
 * `target`a göre yeni id sırası (`planMove` doğruladıktan SONRA çağrılır;
 * komşular burada bulunur kabul edilir).
 */
function reorder(ids: string[], movingId: string, target: MoveTarget): string[] {
  const rest = ids.filter((id) => id !== movingId);
  const at = target.afterId ? rest.indexOf(target.afterId) + 1 : rest.indexOf(target.beforeId!);
  rest.splice(at, 0, movingId);
  return rest;
}

export type MoveResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "anchor_not_found" | "stale" | "self" };

/** Uygulama kimliği için okunabilecek TEK alan kümesi: ad ve görünüş; e-posta, token vb. asla. */
function findClientApp(clientId: string) {
  return db.client.findUnique({
    where: { id: clientId },
    select: {
      name: true,
      appName: true,
      appShortName: true,
      appThemeColor: true,
      appIconBase: true,
    },
  });
}

/**
 * K29 — oturum YOKKEN giriş ekranının kimliği. `clientId` oturumdan değil
 * imzalı iz çerezinden (`verifyPortalTrace`) geliyor; bu yüzden oturum nesnesi
 * istemeyen, `getClientScopedDb`'nin DIŞINDA duran ayrı bir kapı. Dönen
 * alanlar `getApp` ile birebir aynı (ad/ikon/renk): izle hiçbir veri ya da
 * kuyruk sorgusu yapılamasın diye kapsamlı veri katmanına bağlanmıyor.
 * Müşteri silinmişse `null` → çağıran varsayılana düşer.
 */
export function findClientAppForLoginScreen(clientId: string) {
  return findClientApp(clientId);
}

export function getClientScopedDb(session: ClientSession) {
  const { clientId } = session;
  // V13: arşiv videoları kendi bölümünde (V13c); kuyruk, kuyruk dışı ve geçmiş
  // listeleri onları görmez.
  const scope = { clientId, source: "portal" as const, isAd: false, isArchive: false };
  // V13c — yükleme hattı (taslak → tamamlandı) kuyruk ve arşiv için ORTAK:
  // aynı imza, parça ve tamamlama uçları. Bu metotlar yalnızca `draft` ya da
  // yükleme durumuna bakıyor; arşivi dışlasalardı arşive yükleme tamamlanamazdı.
  const uploadScope = { clientId, source: "portal" as const, isAd: false };
  const archiveScope = { clientId, source: "portal" as const, isAd: false, isArchive: true };
  const adScope = { clientId, source: "portal" as const, isAd: true };

  return {
    clientId,

    client: {
      /** Portal başlığı ve bildirim adresi varsayılanı için; sır içeren kolon seçilmez. */
      get: () =>
        db.client.findUnique({
          where: { id: clientId },
          select: { id: true, name: true, email: true },
        }),

      /**
       * V7a — PWA kimliği (manifest, iOS meta). Ayrı metot çünkü her portal
       * sayfasının `<head>`'i bunu istiyor; `get`'in e-posta alanına orada
       * ihtiyaç yok.
       */
      getApp: () => findClientApp(clientId),

      /**
       * Instagram bağlantısının sağlığı (portal uyarısı). Token kolonu yalnızca
       * "dolu mu" kontrolü için okunur; dönen değerde token YOK.
       */
      instagramHealth: async (now: Date = new Date()): Promise<InstagramHealth> => {
        const row = await db.client.findUnique({
          where: { id: clientId },
          select: { instagramUserId: true, instagramAccessToken: true, instagramTokenExpiry: true },
        });
        return row ? instagramHealth(row, now) : { state: "missing" };
      },
    },

    posts: {
      findById: (id: string): Promise<PortalVideo | null> =>
        db.post.findFirst({ where: { id, ...scope }, select: PORTAL_VIDEO_SELECT }),

      /**
       * Dosya başına bir TASLAK post. `status: draft` bilinçli: yükleme
       * tamamlanana kadar post hiçbir akışa (onay, tick, hatırlatma) görünmez
       * ve "kuyruktan çıkarılmış" videodan ayırt edilebilir (ikisinin de
       * `queuePosition`'ı null). `complete` onu `pending`e çevirir.
       */
      createDrafts: (
        files: { ext: string; size?: number; name?: string }[],
        target: UploadTarget = "queue"
      ): Promise<{ id: string; videoKey: string }[]> =>
        db.$transaction(async (tx) => {
          const client = await tx.client.findUnique({
            where: { id: clientId },
            select: { agencyId: true },
          });
          if (!client) throw new Error("Müşteri bulunamadı");
          // V13c: arşivin sırası TASLAKTA, seçim sırasıyla (reklamın
          // `adPosition` gerekçesi, K36): yükleyici videoları paralel
          // tamamlıyor, konum tamamlanmada verilseydi sıra "hangisi önce
          // bitti"ye dönerdi. Taslaklar da sayılır ki eşzamanlı iki seçim
          // aynı konumu almasın.
          const archive = target === "archive";
          let position = 0;
          if (archive) {
            const agg = await tx.post.aggregate({ where: archiveScope, _max: { archivePosition: true } });
            position = agg._max.archivePosition ?? 0;
          }
          const out: { id: string; videoKey: string }[] = [];
          for (const file of files) {
            if (archive) position += POSITION_STEP;
            const post = await tx.post.create({
              data: {
                agencyId: client.agencyId,
                clientId,
                source: "portal",
                ...(archive ? { isArchive: true, archivePosition: position } : {}),
                status: "draft",
                caption: "",
                captionStatus: "pending",
                queuePosition: null,
                // "Aynı video" uyarısı için (bkz. schema.prisma Post.sourceSize).
                sourceSize: file.size ?? null,
                sourceName: file.name ?? null,
              },
              select: { id: true },
            });
            // Anahtar post id'sinden türüyor, yani önce satır doğmalı.
            const key = videoKey(clientId, post.id, file.ext);
            await tx.post.updateMany({ where: { id: post.id, ...uploadScope }, data: { videoKey: key } });
            out.push({ id: post.id, videoKey: key });
          }
          return out;
        }),

      /**
       * "Aynı video" kontrolü (2026-09-28 analizi): verilen boyutlardan biriyle
       * yüklenmiş, taslak OLMAYAN portal videoları. Taslak sayılmaz — yarım
       * kalmış yüklemenin devamı ayrı yol (IndexedDB kaydı); silinen video
       * zaten satır olarak yok.
       */
      findBySourceSize: (sizes: number[], target: UploadTarget = "queue") =>
        db.post.findMany({
          // V13c: arşiv yalnızca arşivle karşılaştırılır — arşiv videosu
          // zaten Instagram'da; eski bir Instagram yayınıyla eşleşmesi
          // beklenen durum, uyarı gürültü olurdu.
          where: {
            ...(target === "archive" ? archiveScope : scope),
            status: { not: "draft" },
            sourceSize: { in: sizes },
          },
          select: {
            id: true,
            sourceSize: true,
            sourceName: true,
            createdAt: true,
            status: true,
            queuePosition: true,
            publishStatus: true,
          },
          orderBy: { createdAt: "desc" },
        }),

      /**
       * V7b — yükleme durumu. `PORTAL_VIDEO_SELECT`e `uploadId` EKLENMEDİ:
       * o seçim istemciye giden yanıtları besliyor, `uploadId` ise hiçbir
       * yanıtta yer almamalı (kolonun yorumu, schema.prisma).
       */
      findUploadState: (
        id: string
      ): Promise<{ id: string; status: string; videoKey: string | null; uploadId: string | null } | null> =>
        db.post.findFirst({
          where: { id, ...uploadScope },
          select: { id: true, status: true, videoKey: true, uploadId: true },
        }),

      /** Taslağa çok parçalı yükleme kimliğini bağlar; yalnızca boş ve `draft` iken. */
      setUploadId: async (id: string, uploadId: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: { id, ...uploadScope, status: "draft", uploadId: null },
          data: { uploadId },
        });
        return result.count === 1;
      },

      /**
       * Parçalar birleşti: kimlik artık R2'de yok (`NoSuchUpload`). Temizlenir
       * ki `complete` yeniden denendiğinde tek PUT yolu gibi yalnızca
       * `headObject`'e baksın ve temizlik cron'u ölü bir kimliği iptal etmeye
       * uğraşmasın. Koşul eski kimlik: araya giren başka bir yazımı ezmesin.
       */
      clearUploadId: async (id: string, uploadId: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: { id, ...uploadScope, uploadId },
          data: { uploadId: null },
        });
        return result.count === 1;
      },

      /**
       * Yükleme başlatılamadıysa (R2 çok parçalı yüklemeyi açamadı) az önce
       * doğan taslaklar geri alınır — günlük tavanı boşa yemesinler. Yalnızca
       * `draft`: bu yol tamamlanmış bir videoya asla dokunmamalı.
       */
      deleteDrafts: async (ids: string[]): Promise<number> => {
        const result = await db.post.deleteMany({
          where: { id: { in: ids }, ...uploadScope, status: "draft" },
        });
        return result.count;
      },

      /** Kuyruk: sıradaki videolar, yayınlanana kadar (hata alan da başta kalır — README §5). */
      listQueue: (): Promise<PortalVideo[]> =>
        db.post.findMany({
          where: {
            ...scope,
            queuePosition: { not: null },
            publishStatus: NOT_DONE,
            // V13: YouTube/TikTok'a giden (ya da yolda olan) taze video artık
            // "sırada" değil, Geçmiş'te; Instagram onu sonra "tekrar" olarak
            // alır. Bu yalnızca Instagram yayın yapamazken olur — yapabiliyorken
            // yeni video önce Instagram'a gider (platform-pick.ts).
            publications: { none: { status: { in: ["claimed", "uploading", "published"] } } },
          },
          orderBy: [{ queuePosition: "asc" }, { createdAt: "asc" }],
          select: PORTAL_VIDEO_SELECT,
        }),

      /** Kuyruk dışı: çıkarılan ya da reddedilen, henüz yayınlanmamış videolar. */
      listOutside: (): Promise<PortalVideo[]> =>
        db.post.findMany({
          where: {
            ...scope,
            queuePosition: null,
            status: { not: "draft" },
            publishStatus: NOT_DONE,
          },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: PORTAL_VIDEO_SELECT,
        }),

      /**
       * Geçmiş: yayınlananlar ve başarısızlar — Instagram'da YA DA YouTube/
       * TikTok'ta. V13b'de YouTube'a giden taze video kuyruktan düşüyor ama
       * burada görünmüyordu (yalnız Instagram'a bakılıyordu); V13c'de eklendi.
       */
      listHistory: (): Promise<PortalVideo[]> =>
        db.post.findMany({
          where: {
            ...scope,
            OR: [
              { publishStatus: { in: ["published", "duplicate", "failed"] } },
              { publications: { some: { status: { in: ["published", "failed_permanent"] } } } },
            ],
          },
          orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
          take: 100,
          select: PORTAL_VIDEO_SELECT,
        }),

      /**
       * Yükleme tamamlandı: taslak → kuyruğun sonu. Koşul `status: draft` —
       * aynı video iki kez tamamlanamaz, yani caption işi de iki kez kuyruğa
       * girmez.
       */
      complete: (id: string, frameKeys: string[]): Promise<boolean> =>
        db.$transaction(async (tx) => {
          // V13c: arşiv taslağı kuyruğa girmez (sırası taslakta verildi).
          // Okuma yalnızca dalı seçmek için; karar yine koşullu yazımda.
          const draft = await tx.post.findFirst({
            where: { id, ...uploadScope, status: "draft" },
            select: { isArchive: true },
          });
          if (!draft) return false;
          const agg = draft.isArchive
            ? null
            : await tx.post.aggregate({
                where: { ...scope, queuePosition: { not: null } },
                _max: { queuePosition: true },
              });
          const result = await tx.post.updateMany({
            where: { id, ...uploadScope, isArchive: draft.isArchive, status: "draft" },
            data: {
              status: "pending",
              frameKeys,
              queuePosition: agg ? positionAtEnd(agg._max.queuePosition) : null,
              captionStatus: "pending",
              captionError: null,
              // Route birleştirmeden sonra zaten temizliyor; burada da
              // sıfırlanıyor ki kuyruktaki bir postta kimlik asla kalmasın.
              uploadId: null,
            },
          });
          return result.count === 1;
        }),

      /**
       * Caption'ı müşteri elle düzenler. Üretim sürerken (`pending`/`generating`)
       * yazmak yasak: üretim bitince düzenleme sessizce ezilirdi. Üretim
       * `failed` ise elle yazılan metin caption'ı hazır sayar — "yeniden üret"
       * dışında ikinci bir çıkış yolu.
       */
      updateCaption: async (id: string, caption: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: {
            id,
            // V13c: arşiv videosunun caption'ı da düzenlenir (YouTube açıklaması).
            ...uploadScope,
            status: { in: ["pending", "approved"] },
            captionStatus: { in: ["ready", "failed"] },
            publishStatus: EDITABLE_PUBLISH,
          },
          data: { caption, captionStatus: "ready", captionError: null },
        });
        return result.count === 1;
      },

      /**
       * V13c — YouTube başlığını müşteri elle düzenler (kuyruk ya da arşiv).
       * `null` = caption'dan türet. YouTube'a yükleme başladıysa ya da çıktıysa
       * değiştirmek anlamsız (başlık yükleme anında gönderiliyor): 409.
       */
      updateYoutubeTitle: async (id: string, title: string | null): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: {
            id,
            ...uploadScope,
            status: { in: ["pending", "approved"] },
            publications: {
              none: { platform: "youtube", status: { in: ["claimed", "uploading", "published"] } },
            },
          },
          data: { youtubeTitle: title },
        });
        return result.count === 1;
      },

      /**
       * K33 öncesinde reddedilmiş videoyu kuyruğun SONUNA `pending` olarak
       * geri alır. Portalda onay/red kalktı, yeni red üretilmiyor; bu yol
       * yalnızca o eski kayıtlar "Kuyruk dışı"nda dururken işe yarar. Onay
       * yazılmaz: sırası gelince tick `autoApprovePost` ile onaylar. Defterde
       * `restored` satırı.
       */
      restoreRejected: (id: string, ip: string): Promise<boolean> =>
        db.$transaction(async (tx) => {
          const agg = await tx.post.aggregate({
            where: { ...scope, queuePosition: { not: null } },
            _max: { queuePosition: true },
          });
          const result = await tx.post.updateMany({
            where: {
              id,
              ...scope,
              status: "rejected",
              queuePosition: null,
              publishStatus: EDITABLE_PUBLISH,
            },
            data: {
              status: "pending",
              rejectionReason: null,
              queuePosition: positionAtEnd(agg._max.queuePosition),
              outsideAt: null,
            },
          });
          if (result.count !== 1) return false;
          await tx.approvalAudit.create({ data: { postId: id, action: "restored", ip } });
          return true;
        }),

      /**
       * "Kuyruk dışı" videoyu kalıcı siler — gövde `deleteOutsideVideo`'da
       * (V9 temizliğiyle ortak). `null` = silinmedi (yok, başkasının ya da
       * silinebilir durumda değil); route ayrımı `findById` ile yapar.
       */
      deleteOutside: (id: string): Promise<{ videoKey: string | null; frameKeys: string[] } | null> =>
        deleteOutsideVideo(id, clientId),

      removeFromQueue: async (id: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: { id, ...scope, queuePosition: { not: null }, publishStatus: EDITABLE_PUBLISH },
          // V9: 3 günlük silme sayacı bu andan başlar.
          data: { queuePosition: null, outsideAt: new Date() },
        });
        return result.count === 1;
      },

      /**
       * "Tekrar dene": hata → idle; video kuyruktaki yerinde bir sonraki slotu
       * bekler. `slotAt` da temizlenir: tick eski sahiplenmeyi zaten bayat
       * sayıyor ama "bu post artık hiçbir slota bağlı değil" niyeti açık dursun.
       */
      retry: async (id: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: { id, ...scope, publishStatus: "failed", queuePosition: { not: null } },
          data: { publishStatus: "idle", publishError: null, slotAt: null },
        });
        return result.count === 1;
      },

      /**
       * "Sona at": videoyu kuyruğun sonuna taşır. Hata almış videoda yayın
       * durumu da `idle`'a döner (sırası gelince yeniden denensin); kuyruktan
       * çıkarılmış bir videoyu kuyruğa GERİ almanın yolu da bu. Reddedilen ve
       * yüklemesi bitmemiş video alınmaz.
       */
      moveToEnd: (id: string): Promise<boolean> =>
        db.$transaction(async (tx) => {
          const current = await tx.post.findFirst({
            where: { id, ...scope },
            select: { publishStatus: true },
          });
          const agg = await tx.post.aggregate({
            where: { ...scope, queuePosition: { not: null }, id: { not: id } },
            _max: { queuePosition: true },
          });
          const result = await tx.post.updateMany({
            where: {
              id,
              ...scope,
              status: { in: ["pending", "approved"] },
              publishStatus: EDITABLE_PUBLISH,
            },
            data: {
              queuePosition: positionAtEnd(agg._max.queuePosition),
              publishStatus: "idle",
              publishError: null,
              // Kuyruk dışından geri alınan videonun silme sayacı durur.
              outsideAt: null,
            },
          });
          if (result.count !== 1) return false;
          // `slotAt` YALNIZCA hatalı videoda temizlenir ("tekrar dene" ile aynı
          // niyet). `idle` bir videoda dolu `slotAt`, tick'in onu şu an bir
          // slota sahiplendiği anlamına gelebilir (bkz. queue-db
          // `claimPostForSlot`); onu silmek aynı videonun ikinci bir slota da
          // sahiplenilmesine kapı açardı.
          if (current?.publishStatus === "failed") {
            await tx.post.updateMany({
              where: { id, ...scope, publishStatus: "idle" },
              data: { slotAt: null },
            });
          }
          return true;
        }),

      /** Sürükle-bırak / ok tuşları. Hesap `portal-order.ts`'te (saf, testli). */
      move: (id: string, target: MoveTarget): Promise<MoveResult> =>
        db.$transaction(async (tx) => {
          const queue = await tx.post.findMany({
            where: {
              ...scope,
              queuePosition: { not: null },
              publishStatus: NOT_DONE,
            },
            orderBy: [{ queuePosition: "asc" }, { createdAt: "asc" }],
            select: { id: true, queuePosition: true, publishStatus: true },
          });
          const moving = queue.find((item) => item.id === id);
          // Yayın kilidi alınmış video yerinden oynamaz: tick onu şu an
          // yayınlıyor, sırası artık anlamsız.
          if (!moving || moving.publishStatus === "publishing") {
            return { ok: false, reason: "not_found" } as const;
          }
          const plan = planMove(
            queue.map((item) => ({ id: item.id, queuePosition: item.queuePosition as number })),
            id,
            target
          );
          if (plan.kind === "error") {
            return {
              ok: false,
              reason: plan.reason === "not_in_queue" ? "not_found" : plan.reason,
            } as const;
          }
          if (plan.kind === "single") {
            await tx.post.updateMany({
              where: { id, ...scope, queuePosition: { not: null } },
              data: { queuePosition: plan.position },
            });
          } else {
            // Float çözünürlüğü tükendi: bütün kuyruk eşit aralıkla yeniden
            // numaralanır (adım `queue.ts`te). Her satır yine kapsam
            // filtresiyle — id listesi DB'den gelse bile.
            for (const row of renumberPositions(plan.order)) {
              await tx.post.updateMany({
                where: { id: row.id, ...scope, queuePosition: { not: null } },
                data: { queuePosition: row.queuePosition },
              });
            }
          }
          return { ok: true } as const;
        }),

      /**
       * Yeniden üretim isteği. Üretim zaten sürüyorsa ikinci iş kuyruğa
       * atılmaz. `status`a dokunulmaz: portalda onay yok (K33), caption
       * `ready` olmadan tick videoyu zaten seçmiyor.
       *
       * `pending` de kabul — ama yalnızca TAKILMIŞSA (son değişiklik
       * `STUCK_PENDING_MS`'ten eski): yüklemedeki QStash çağrısı başarısız
       * olduysa post sonsuza kadar `pending` kalırdı ve kullanıcının elinde
       * onu kurtaracak buton olmazdı. Taze `pending`de iş zaten yolda.
       */
      requestRegenerate: async (id: string, now: Date = new Date()): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: {
            id,
            // V13c: arşiv videosunun caption'ı da yeniden üretilebilir.
            ...uploadScope,
            status: { in: ["pending", "approved"] },
            OR: [
              { captionStatus: { in: ["ready", "failed"] } },
              {
                captionStatus: "pending",
                updatedAt: { lt: new Date(now.getTime() - STUCK_PENDING_MS) },
              },
            ],
            publishStatus: EDITABLE_PUBLISH,
          },
          data: { captionStatus: "pending", captionError: null },
        });
        return result.count === 1;
      },
    },

    /**
     * V7c — bu KULLANICININ (müşterinin değil) bildirim abonelikleri. Kapsam
     * iki katlı: `clientUserId` oturumdan, `clientUser.clientId` de oturumdan
     * — kullanıcı başka müşteriye taşındıysa satırlara dokunulmaz.
     * `p256dh`/`auth` hiçbir dönüşte yer almaz.
     */
    push: {
      /** Bu cihaz (endpoint) bu kullanıcıya mı kayıtlı? */
      isSubscribed: async (endpoint: string): Promise<boolean> =>
        (await db.pushSubscription.count({
          where: { endpoint, clientUserId: session.clientUserId, clientUser: { clientId } },
        })) === 1,

      /**
       * Upsert by endpoint. Endpoint başka bir kullanıcıya kayıtlıysa satır bu
       * kullanıcıya GEÇER: aynı telefonda artık bu kişi oturum açıp bildirimi
       * açtı; önceki kişinin bildirimleri bu cihaza düşmeye devam etmemeli.
       * Anahtarlar da yenilenir (tarayıcı aboneliği yenilemiş olabilir) ve hata
       * sayacı sıfırlanır.
       *
       * Kullanıcı başına en fazla `maxPerUser` cihaz: fazlası en eskiden
       * silinir. Sahte endpoint'lerle tablo şişirilemesin ve her bildirimde
       * push servisine giden istek sayısı sınırlı kalsın.
       */
      subscribe: (
        input: { endpoint: string; p256dh: string; auth: string; userAgent: string | null },
        maxPerUser: number
      ): Promise<void> =>
        db.$transaction(async (tx) => {
          const data = {
            clientUserId: session.clientUserId,
            p256dh: input.p256dh,
            auth: input.auth,
            userAgent: input.userAgent,
          };
          await tx.pushSubscription.upsert({
            where: { endpoint: input.endpoint },
            create: { ...data, endpoint: input.endpoint },
            update: { ...data, failCount: 0 },
          });
          const surplus = await tx.pushSubscription.findMany({
            where: { clientUserId: session.clientUserId, clientUser: { clientId } },
            orderBy: { createdAt: "desc" },
            skip: maxPerUser,
            select: { id: true },
          });
          if (surplus.length > 0) {
            await tx.pushSubscription.deleteMany({
              where: {
                id: { in: surplus.map((row) => row.id) },
                clientUserId: session.clientUserId,
              },
            });
          }
        }),

      /** Yalnızca KENDİ aboneliği; başkasının endpoint'i verilirse `false` (route 404). */
      unsubscribe: async (endpoint: string): Promise<boolean> => {
        const result = await db.pushSubscription.deleteMany({
          where: { endpoint, clientUserId: session.clientUserId, clientUser: { clientId } },
        });
        return result.count === 1;
      },
    },

    /**
     * V12 — reklam havuzu (K36). Videodan ayrı yüzey: reklamın kuyruğu,
     * caption üretimi ve kare çıkarma yok; tek görsel, sırası yükleme sırası.
     */
    ads: {
      /**
       * Dosya başına bir TASLAK reklam (`createDrafts`in görsel ikizi).
       * `captionStatus` null: reklamın metni üretilmiyor, varsayılan metin ya
       * da elle yazılan kullanılıyor — `pending` verilseydi caption hattı ve
       * "takılı caption" kurtarması reklamı video sanıp kilitlemeye çalışırdı.
       */
      createDrafts: (files: { name?: string; size?: number }[]): Promise<{ id: string; imageKey: string }[]> =>
        db.$transaction(async (tx) => {
          const client = await tx.client.findUnique({
            where: { id: clientId },
            select: { agencyId: true },
          });
          if (!client) throw new Error("Müşteri bulunamadı");
          // V12c: konum TASLAKTA, seçim sırasıyla verilir. Yükleyici
          // görselleri paralel tamamlıyor; konum tamamlanmada verilseydi
          // havuz sırası "hangisi önce bitti"ye dönerdi. Taslaklar da sayılır:
          // iki eşzamanlı seçim aynı konumu almasın (yarışta eşitlik `createdAt`
          // ile bozulur, sıra yine kararlı).
          const agg = await tx.post.aggregate({ where: adScope, _max: { adPosition: true } });
          let position = agg._max.adPosition ?? 0;
          const out: { id: string; imageKey: string }[] = [];
          for (const file of files) {
            position += POSITION_STEP;
            const post = await tx.post.create({
              data: {
                agencyId: client.agencyId,
                clientId,
                source: "portal",
                isAd: true,
                adPosition: position,
                status: "draft",
                caption: "",
                captionStatus: null,
                queuePosition: null,
                sourceSize: file.size ?? null,
                sourceName: file.name ?? null,
              },
              select: { id: true },
            });
            const key = adImageKey(clientId, post.id);
            await tx.post.updateMany({ where: { id: post.id, ...adScope }, data: { imageKey: key } });
            out.push({ id: post.id, imageKey: key });
          }
          return out;
        }),

      /** 404 / 409 ayrımı ve yükleme durumu için; başka müşterinin reklamı `null`. */
      findState: (id: string) =>
        db.post.findFirst({
          where: { id, ...adScope },
          select: { id: true, status: true, publishStatus: true, imageKey: true },
        }),

      /** İmzalama patladıysa bu istekte doğan taslaklar geri alınır (video yolu deseni). */
      deleteDrafts: async (ids: string[]): Promise<number> => {
        const result = await db.post.deleteMany({
          where: { id: { in: ids }, ...adScope, status: "draft" },
        });
        return result.count;
      },

      /** Yükleme doğrulandı: taslak → havuz. Aynı reklam iki kez tamamlanamaz. */
      complete: async (id: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: { id, ...adScope, status: "draft" },
          data: { status: "pending" },
        });
        return result.count === 1;
      },

      /** Havuz + yayınlananlar; sıralama çağıranda (`compareAds`). */
      list: () =>
        db.post.findMany({
          where: { ...adScope, status: { not: "draft" } },
          select: {
            id: true,
            caption: true,
            status: true,
            publishStatus: true,
            publishError: true,
            igPermalink: true,
            publishedAt: true,
            imageKey: true,
            sourceName: true,
            createdAt: true,
            adPosition: true,
          },
        }),

      /**
       * Reklama özel metin; boş = varsayılan metin. Yalnızca henüz yayına
       * girmemiş reklamda (`publishing` kilitliyken hiçbir şey değişmez).
       */
      updateCaption: async (id: string, caption: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: {
            id,
            ...adScope,
            status: { in: ["pending", "approved"] },
            publishStatus: EDITABLE_PUBLISH,
          },
          data: { caption },
        });
        return result.count === 1;
      },

      /**
       * "Tekrar dene": hata → havuz. `slotAt` de boşalır, yoksa
       * `claimAdForSlot` (`slotAt: null` şartı) reklamı bir daha seçemezdi.
       */
      retry: async (id: string): Promise<boolean> => {
        const result = await db.post.updateMany({
          where: { id, ...adScope, publishStatus: "failed" },
          data: { publishStatus: "idle", publishError: null, slotAt: null },
        });
        return result.count === 1;
      },

      /**
       * Yayınlanmamış reklamı kalıcı siler (taslak dahil). Yayınlanan reklam
       * silinmez — Instagram'da canlı ve geçmişte iz olarak kalmalı;
       * `publishing` şu an Instagram'a gidiyor. `deleteOutsideVideo` ile aynı
       * desen: çocuk satırlar önce, karar son `deleteMany`nin koşulunda,
       * R2 commit'ten SONRA (çağıran siler). `null` = silinmedi.
       */
      delete: async (id: string): Promise<{ imageKey: string | null } | null> => {
        const where = { id, ...adScope, publishStatus: EDITABLE_PUBLISH };
        try {
          return await db.$transaction(async (tx) => {
            const row = await tx.post.findFirst({ where, select: { imageKey: true } });
            if (!row) return null;
            await tx.slotRun.updateMany({ where: { postId: id, clientId }, data: { postId: null } });
            await tx.approvalAudit.deleteMany({ where: { postId: id } });
            const result = await tx.post.deleteMany({ where });
            if (result.count !== 1) throw new DeleteRaceLostError();
            return row;
          });
        } catch (error) {
          if (error instanceof DeleteRaceLostError) return null;
          // P2003: yarışan tick araya audit satırı soktu; reklam yerinde.
          if ((error as { code?: string }).code === "P2003") return null;
          throw error;
        }
      },

      /**
       * V12c — havuzda taşıma (basılı tut, sürükle). `posts.move`un reklam
       * ikizi: hesap aynı saf `planMove`, yalnızca konum kolonu `adPosition`.
       * Yalnızca HAVUZDAKİ reklam taşınır ve komşu olabilir: yayınlanmış ya da
       * şu an yayınlanan reklamın sırası artık anlamsız, taslak henüz havuzda
       * değil. Komşu id'leri de bu kapsamlı listeden çözülür — başka müşterinin
       * reklamı "komşu bulunamadı"ya düşer.
       */
      move: (id: string, target: MoveTarget): Promise<MoveResult> =>
        db.$transaction(async (tx) => {
          const rows = await tx.post.findMany({
            where: { ...adScope, status: { not: "draft" }, publishStatus: EDITABLE_PUBLISH },
            select: {
              id: true,
              status: true,
              publishStatus: true,
              createdAt: true,
              sourceName: true,
              adPosition: true,
            },
          });
          // Ekrandaki sıra = tick'in sırası (`compareAds`); konumu olmayan
          // satır varsa planın "single" dalı sonsuzla ortalama alamaz —
          // önce bütün havuz o sırayla numaralanır.
          const pool = [...rows].sort(compareAds);
          if (!pool.some((row) => row.id === id)) return { ok: false, reason: "not_found" } as const;
          const hasGap = pool.some((row) => row.adPosition === null);
          const plan = planMove(
            pool.map((row, index) => ({
              id: row.id,
              queuePosition: hasGap ? (index + 1) * POSITION_STEP : (row.adPosition as number),
            })),
            id,
            target
          );
          if (plan.kind === "error") {
            return {
              ok: false,
              reason: plan.reason === "not_in_queue" ? "not_found" : plan.reason,
            } as const;
          }
          const writes =
            plan.kind === "single" && !hasGap
              ? [{ id, queuePosition: plan.position }]
              : renumberPositions(
                  plan.kind === "renumber"
                    ? plan.order
                    : // Boşluklu havuzda tek satır yazılamaz: yeni sıra tam yazılır.
                      reorder(pool.map((row) => row.id), id, target)
                );
          for (const row of writes) {
            await tx.post.updateMany({
              where: { id: row.id, ...adScope, publishStatus: EDITABLE_PUBLISH },
              data: { adPosition: row.queuePosition },
            });
          }
          return { ok: true } as const;
        }),

      /** Son reklamdan beri yayınlanan video sayısı — tick'in sayacıyla aynı tanım. */
      publishedVideosSince: (from: Date): Promise<number> =>
        db.post.count({
          where: { ...scope, publishStatus: "published", publishedAt: { gt: from } },
        }),
    },

    storage: {
      /** R2'de YALNIZCA bu müşterinin önekindeki kullanım (Ayarlar göstergesi). */
      usage: (): Promise<PrefixUsage> => prefixUsage(clientStoragePrefix(clientId)),
    },

    settings: {
      get: (): Promise<PublishSettings | null> =>
        db.publishSettings.findUnique({ where: { clientId } }),

      // `input.days` yoksa (eski istemci) Prisma alanı hiç yazmaz: güncellemede
      // mevcut gün seçimi korunur, ilk kayıtta şema varsayılanı (tüm günler) gelir.
      upsert: (input: PublishSettingsInput): Promise<PublishSettings> =>
        db.publishSettings.upsert({
          where: { clientId },
          create: { clientId, ...input },
          update: input,
        }),

      /**
       * V12 — reklam ayarları. Video ayarından AYRI yazım: önbellekteki eski
       * PWA'nın Ayarlar formu reklam alanlarını bilmiyor; ortak bir PUT onları
       * ya sıfırlar ya da her alanı "gelmediyse koru" diye dallandırmak
       * gerekirdi. Ayar satırı yoksa (yayın saatleri hiç kaydedilmemiş) `false`:
       * reklam video takvimine bağlı, takvimsiz müşteride anlamı yok.
       */
      updateAds: async (input: AdSettingsInput): Promise<boolean> => {
        const result = await db.publishSettings.updateMany({ where: { clientId }, data: input });
        return result.count === 1;
      },
    },

    /**
     * V13c — arşiv: Instagram'da zaten olan eski videolar, yalnızca YouTube ve
     * TikTok'a gider (K37). Kuyruk/kuyruk dışı/geçmiş listeleri onları görmez
     * (`scope`), bu nesne yalnız onları görür.
     */
    archive: {
      /** Yükleme sırasıyla; tamamlanmamış taslak yok. */
      list: (): Promise<PortalVideo[]> =>
        db.post.findMany({
          where: { ...archiveScope, status: { not: "draft" } },
          orderBy: [{ archivePosition: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
          take: 500,
          select: PORTAL_VIDEO_SELECT,
        }),

      findById: (id: string): Promise<PortalVideo | null> =>
        db.post.findFirst({ where: { id, ...archiveScope }, select: PORTAL_VIDEO_SELECT }),

      /**
       * Henüz hiçbir platforma gitmemiş arşiv videosunu kalıcı siler (yanlış
       * yüklenen video için). Gövde kuyruk dışı silmeyle aynı; tanım
       * `DELETABLE_OUTSIDE`, yalnızca arşiv işaretiyle — yayın kaydı olan
       * (yolda ya da çıkmış) video orada da silinmez.
       */
      remove: (id: string): Promise<{ videoKey: string | null; frameKeys: string[] } | null> =>
        deleteOutsideVideo(id, clientId, { isArchive: true }),
    },

    /**
     * V13b — YouTube/TikTok saatleri ve bağlantı durumu. Token SEÇİLMEZ:
     * bu nesne yalnızca ekrana giden bilgiyi taşır.
     */
    platforms: {
      list: () =>
        Promise.all([
          db.platformSchedule.findMany({
            where: { clientId },
            select: { platform: true, days: true, slots: true },
          }),
          db.clientChannel.findMany({
            where: { clientId },
            select: { platform: true, status: true, displayName: true, connectedAt: true },
          }),
        ]).then(([schedules, channels]) => ({ schedules, channels })),

      /**
       * V13c — saklama sayacının "beklenen" platformları: bağlı VE takvimi
       * çalışan YouTube/TikTok (`media-retention.ts > activeOtherPlatforms`
       * ile aynı tanım; ekrandaki gün ile silinme günü ayrışmasın).
       */
      activeOthers: async (): Promise<("youtube" | "tiktok")[]> => {
        const [channels, schedules] = await Promise.all([
          db.clientChannel.findMany({ where: { clientId, status: "connected" }, select: { platform: true } }),
          db.platformSchedule.findMany({ where: { clientId, enabled: true }, select: { platform: true } }),
        ]);
        const enabled = new Set(schedules.map((row) => row.platform));
        return channels
          .map((row) => row.platform)
          .filter((platform): platform is "youtube" | "tiktok" => platform !== "instagram" && enabled.has(platform));
      },

      upsert: (input: PlatformScheduleInput) => {
        // `enabled` türetilmiş (bkz. şema): gün VE saat seçiliyse çalışır.
        const data = {
          days: input.days,
          slots: input.slots,
          enabled: input.days.length > 0 && input.slots.length > 0,
        };
        return db.platformSchedule.upsert({
          where: { clientId_platform: { clientId, platform: input.platform } },
          create: { clientId, platform: input.platform, ...data },
          update: data,
          select: { platform: true, days: true, slots: true },
        });
      },
    },
  };
}

export type ClientScopedDb = ReturnType<typeof getClientScopedDb>;
