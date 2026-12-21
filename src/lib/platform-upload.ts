import type { Platform, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { tryDecryptSecret } from "@/lib/crypto";
import { notifyAgencyTeam } from "@/lib/agency-notify";
import { sendAlert } from "@/lib/alerts";
import { markChannelRevoked, PLATFORM_LABEL, tiktokAccessToken, type ChannelPlatform } from "@/lib/channels";
import { MAX_PUBLICATION_ATTEMPTS } from "@/lib/platform-pick";
import { enqueuePlatformUpload } from "@/lib/qstash";
import { finishSlotRun } from "@/lib/queue-db";
import { SLOT_WINDOW_MS } from "@/lib/queue";
import { getObjectRange, headObject } from "@/lib/storage-r2";
import {
  UPLOAD_CHUNK_BYTES,
  YouTubeError,
  queryUpload,
  refreshAccessToken,
  startUpload,
  uploadChunk,
  videoDescription,
  videoTags,
  videoTitle,
  type UploadProgress,
} from "@/lib/youtube";
import {
  TikTokError,
  TikTokIncompleteChunkError,
  chunkPlan,
  chunkRange,
  fetchPostStatus,
  initInboxUpload,
  putChunk,
} from "@/lib/tiktok";
import { notifyClientUsers } from "@/lib/push";
import { tiktokDraftPush } from "@/lib/push-messages";

/**
 * V13b (K37) — YouTube'a yükleme işçisi. Tick slotta videoyu seçip
 * `PostPublication(claimed)` yazar ve bu işçiyi QStash ile tetikler; yükleme
 * dakikalar sürebildiği için 300 sn'lik kendi fonksiyonunda koşar
 * (`/api/platform/upload/[id]`), tick'in 60 sn varsayımlarına dokunmaz.
 *
 * Durum makinesi (`PostPublication.status`):
 *   claimed ──(işçi alır)──▶ uploading ──▶ published
 *      ▲                        │  ├──▶ failed            (geçici hata, 3. deneme)
 *      └──(süre doldu / geçici hata, deneme kaldı)        └──▶ failed_permanent
 *   Kanal kopuksa ya da izin geri alınmışsa satır SİLİNİR: video harcanmaz,
 *   havuza döner (Instagram'daki "bağlı değil" deseni).
 *
 * Mükerrer video riski: yükleme bittiği halde sonucu yazamadan ölen deneme,
 * yeniden başlarsa ikinci bir video yaratırdı. Bu yüzden yükleme oturumunun
 * adresi (`uploadUri`) baytlar gitmeden ÖNCE yazılır ve her devam önce
 * YouTube'a "ne kadarını aldın" diye sorar (`queryUpload`).
 *
 * ASLA throw etmez (`publish-post.ts > neverThrows` deseni): bağlantı
 * koparsa en kötü ihtimalle satır `uploading` kalır, süpürücü onu bayat
 * sayıp `claimed`a geri çeker.
 */

/** Fonksiyon tavanı 300 sn; bu süreden sonra yeni parça başlamaz, iş devam mesajına kalır. */
export const UPLOAD_DEADLINE_MS = 240_000;
/** `uploading` bu kadar sessiz kaldıysa sahibi ölmüş sayılır (tavan + pay). */
export const STALE_UPLOADING_MS = 6 * 60_000;
/** `claimed` bu kadar bekliyorsa QStash mesajı kaybolmuş sayılır. */
export const STALE_CLAIMED_MS = 2 * 60_000;
/**
 * V13d — TikTok baytları aldıktan sonra taslağı işleyip gelen kutusuna
 * bırakıyor (512 MB'a kadar yarım dakikadan az). Sonuç bu kadar sonra sorulur.
 */
export const TIKTOK_STATUS_DELAY_S = 60;
/** Slottan bu kadar sonra hâlâ "işleniyor" diyen gönderim takılmış sayılır. */
export const TIKTOK_CONFIRM_TIMEOUT_MS = 60 * 60_000;

export type UploadOutcome =
  | "published"
  | "continue"
  | "busy"
  | "missing"
  | "released"
  | "quota"
  | "retry"
  | "failed"
  | "failed_permanent";

type Publication = Prisma.PostPublicationGetPayload<{
  include: {
    post: { select: { caption: true; youtubeTitle: true; videoKey: true } };
    client: { select: { name: true; agencyId: true; agency: { select: { email: true } } } };
  };
}>;

/** Hata metni sınıfı fark etmeksizin sırsız: iki sağlayıcının hatası da yalnızca durum + kod taşır. */
function safeMessage(error: unknown): string {
  return error instanceof YouTubeError || error instanceof TikTokError ? error.message : (error as Error).name;
}

export async function runPlatformUpload(
  publicationId: string,
  clock: () => number = Date.now
): Promise<UploadOutcome> {
  const startedAt = clock();
  try {
    return await runInner(publicationId, startedAt, clock);
  } catch (error) {
    // DB koptu ya da beklenmeyen bir şey: satır olduğu yerde kalır, süpürücü
    // bayat `uploading`i `claimed`a çeker. QStash'in kendi tekrarı da gelir.
    console.error(`[platform-upload] ${publicationId} beklenmedik hata:`, safeMessage(error));
    return "retry";
  }
}

async function runInner(id: string, startedAt: number, clock: () => number): Promise<UploadOutcome> {
  const now = new Date(startedAt);
  // Sahiplen: koşullu UPDATE (CLAUDE.md yarış koruması). QStash aynı mesajı
  // iki kez teslim etse bile yalnızca biri `uploading`e geçirir.
  const claimed = await db.postPublication.updateMany({
    where: {
      id,
      OR: [
        { status: "claimed" },
        { status: "uploading", updatedAt: { lt: new Date(now.getTime() - STALE_UPLOADING_MS) } },
      ],
    },
    data: { status: "uploading" },
  });
  if (claimed.count !== 1) {
    return (await db.postPublication.count({ where: { id } })) === 0 ? "missing" : "busy";
  }

  const pub = await db.postPublication.findUniqueOrThrow({
    where: { id },
    include: {
      post: { select: { caption: true, youtubeTitle: true, videoKey: true } },
      client: { select: { name: true, agencyId: true, agency: { select: { email: true } } } },
    },
  });
  if (pub.platform === "tiktok") return runTiktok(pub, startedAt, clock);
  if (pub.platform !== "youtube") return release(pub, "Bu platforma yükleme yok");

  const channel = await db.clientChannel.findUnique({
    where: { clientId_platform: { clientId: pub.clientId, platform: "youtube" } },
    select: { status: true, refreshToken: true },
  });
  const refreshToken =
    channel?.status === "connected" && channel.refreshToken ? tryDecryptSecret(channel.refreshToken) : null;
  if (!refreshToken) return release(pub, "YouTube bağlı değil — video harcanmadı");
  if (!pub.post.videoKey) return failPermanent(pub, "Videonun dosyası artık yok");

  try {
    let accessToken: string;
    try {
      accessToken = await refreshAccessToken(refreshToken);
    } catch (error) {
      if (error instanceof YouTubeError && error.kind === "auth") {
        await markChannelRevoked(pub.clientId, "youtube");
        return release(pub, "YouTube izni geri alınmış — video harcanmadı");
      }
      throw error;
    }

    // Video özgün oranıyla gider. #117'nin beyaz bantlı 9:16 kopyası
    // (video-vertical.ts) 2026-12-08'de kapatıldı: kullanıcı kare videonun
    // Shorts'taki eski hâlini daha iyi buldu. Kapatırken prod'da açık yükleme
    // oturumu yoktu; yani hiçbir oturum kopyanın baytlarıyla sürmüyor.
    const source = { key: pub.post.videoKey };
    const head = await headObject(source.key);
    if (!head || head.size <= 0) return failPermanent(pub, "Videonun dosyası bulunamadı");
    const size = head.size;

    let uploadUri = pub.uploadUri;
    let progress: UploadProgress = { done: false, nextByte: 0 };
    if (uploadUri) {
      try {
        progress = await queryUpload(uploadUri, accessToken, size);
      } catch (error) {
        // Oturum düşmüş (YouTube'da ~1 hafta): baytlar hiç tamamlanmadı, baştan açılır.
        if (!(error instanceof YouTubeError && error.kind === "session")) throw error;
        uploadUri = null;
      }
    }
    if (!uploadUri) {
      uploadUri = await startUpload({
        accessToken,
        size,
        contentType: head.contentType?.startsWith("video/") ? head.contentType : "video/mp4",
        tags: videoTags(pub.post.caption),
        title: videoTitle(pub.post.youtubeTitle, pub.post.caption),
        description: videoDescription(pub.post.caption),
      });
      // Baytlardan ÖNCE: bu satır yazılmadan yükleme başlamaz (mükerrer video koruması).
      await db.postPublication.updateMany({ where: { id, status: "uploading" }, data: { uploadUri } });
      progress = { done: false, nextByte: 0 };
    }

    while (!progress.done) {
      if (clock() - startedAt > UPLOAD_DEADLINE_MS) {
        // Süre bitiyor: sırayı bırak, kendine devam mesajı at. `uploadUri`
        // durduğu için devam baştan değil kaldığı yerden başlar.
        await db.postPublication.updateMany({ where: { id, status: "uploading" }, data: { status: "claimed" } });
        await enqueuePlatformUpload(id);
        return "continue";
      }
      const start = progress.nextByte;
      const end = Math.min(start + UPLOAD_CHUNK_BYTES, size) - 1;
      const bytes = await getObjectRange(source.key, start, end);
      progress = await uploadChunk({ uploadUri, accessToken, start, bytes, size });
      // Canlılık: `updatedAt` tazelenir ki süpürücü bu denemeyi ölü sanmasın.
      await db.postPublication.updateMany({ where: { id, status: "uploading" }, data: { error: null } });
    }

    const published = await db.postPublication.updateMany({
      where: { id, status: "uploading" },
      data: {
        status: "published",
        externalId: progress.videoId,
        publishedAt: new Date(clock()),
        uploadUri: null,
        error: null,
      },
    });
    if (published.count === 1) {
      await finishSlot(pub, { outcome: "published" });
    }
    return "published";
  } catch (error) {
    if (!(error instanceof YouTubeError)) throw error;
    if (error.kind === "quota") {
      // Kota bir günlük; video harcanmaz (deneme sayılmaz), yarın yeniden aday.
      await db.postPublication.updateMany({
        where: { id, status: "uploading" },
        data: { status: "failed", error: error.message },
      });
      await finishSlot(pub, { outcome: "empty", detail: "YouTube günlük sınırı doldu — video harcanmadı" });
      return "quota";
    }
    if (error.kind === "permanent") return failPermanent(pub, error.message);
    return retryOrFail(pub, error.message);
  }
}

// ─── TikTok (V13d) ─────────────────────────────────────────────────────────

/**
 * TikTok taslak gönderimi. YouTube'dan farkı: sonuç senkron gelmiyor —
 * baytlar bittikten sonra TikTok taslağı işleyip gelen kutusuna bırakıyor.
 * İşçi bu yüzden iki kez koşar: (1) gönderimi açar ve baytları yollar,
 * kendine `TIKTOK_STATUS_DELAY_S` sonrası için mesaj bırakır; (2) durumu
 * sorar ve `published` yazar. Sürekli yoklama yok (Neon, K32).
 *
 * Satırdaki işaretler:
 *   • `externalId` (publish_id) baytlardan ÖNCE yazılır: ölen deneme yeniden
 *     başlarsa önce "o gönderim ne oldu" diye sorulur — taslak zaten gittiyse
 *     ikinci bir taslak açılmaz.
 *   • `uploadUri` = TikTok'un `upload_url`i; baytlar bitince `null`a çekilir.
 *     `externalId` dolu + `uploadUri` boş = "baytlar gitti, sonuç bekleniyor".
 *     `uploadUri` doluysa yükleme yarıda kalmıştır: tamamlanmamış gönderim
 *     taslağa dönüşmez (`upload_url` 1 saatte ölür), yenisi açılır.
 */
async function runTiktok(pub: Publication, startedAt: number, clock: () => number): Promise<UploadOutcome> {
  const bytesSent = pub.externalId !== null && pub.uploadUri === null;
  const access = await tiktokAccessToken(pub.clientId);
  if (!access.ok) {
    // Baytlar TikTok'a ulaştıysa taslak büyük ihtimalle gelen kutusunda;
    // videoyu havuza döndürmek, yeniden bağlanınca ikinci taslak demekti.
    if (bytesSent) return markTiktokDelivered(pub, clock, { notify: false });
    return release(
      pub,
      access.reason === "revoked" ? "TikTok izni geri alınmış — video harcanmadı" : "TikTok bağlı değil — video harcanmadı"
    );
  }
  const accessToken = access.accessToken;

  try {
    if (pub.externalId) {
      const status = await fetchPostStatus(accessToken, pub.externalId);
      if (status.state === "delivered") return markTiktokDelivered(pub, clock, { notify: true });
      if (status.state === "failed") {
        // Başarısız gönderim bir daha tamamlanmaz; yeniden denemede yenisi açılsın.
        await db.postPublication.updateMany({
          where: { id: pub.id, status: "uploading" },
          data: { externalId: null, uploadUri: null },
        });
        return handleTiktokError(pub, status.error);
      }
      if (bytesSent) {
        if (clock() - pub.slotAt.getTime() > TIKTOK_CONFIRM_TIMEOUT_MS) {
          await db.postPublication.updateMany({
            where: { id: pub.id, status: "uploading" },
            data: { externalId: null, uploadUri: null },
          });
          return retryOrFail(pub, "TikTok gönderimi bir saatte tamamlanmadı");
        }
        return scheduleTiktokCheck(pub.id);
      }
      // Yarıda kalmış yükleme: aşağıda yenisi açılır.
    }

    if (!pub.post.videoKey) return failPermanent(pub, "Videonun dosyası artık yok");
    // YouTube'la aynı karar: özgün oran (dikey çevirme 2026-12-08'de kapatıldı).
    const source = { key: pub.post.videoKey };
    const head = await headObject(source.key);
    if (!head || head.size <= 0) return failPermanent(pub, "Videonun dosyası bulunamadı");
    const size = head.size;
    const plan = chunkPlan(size);
    const contentType = head.contentType?.startsWith("video/") ? head.contentType : "video/mp4";

    const { publishId, uploadUrl } = await initInboxUpload({ accessToken, size, plan });
    // Baytlardan ÖNCE (mükerrer taslak koruması, yukarıdaki not).
    await db.postPublication.updateMany({
      where: { id: pub.id, status: "uploading" },
      data: { externalId: publishId, uploadUri: uploadUrl },
    });

    for (let index = 0; index < plan.totalChunks; index += 1) {
      if (clock() - startedAt > UPLOAD_DEADLINE_MS) {
        // TikTok yarım yüklemeyi kaldığı yerden sürdürmeyi belgelemiyor;
        // devam çağrısı bu gönderimi bırakıp yenisini açar (videolar küçük,
        // bu dal pratikte yalnız çok yavaş bir R2 okumasında çalışır).
        await db.postPublication.updateMany({ where: { id: pub.id, status: "uploading" }, data: { status: "claimed" } });
        await enqueuePlatformUpload(pub.id);
        return "continue";
      }
      const { start, end } = chunkRange(plan, index, size);
      const bytes = await getObjectRange(source.key, start, end);
      // Kısa okunan dilim TikTok'a gitmez: `putChunk` Content-Range'i eldeki
      // bayttan kurduğu için kısa parça "tutarlı" görünür, sıradaki parça
      // boşluğun ötesinden eklenir ve taslak o noktada kesilir.
      if (bytes.length !== end - start + 1) {
        throw new TikTokIncompleteChunkError(`R2 dilimi eksik okundu: ${bytes.length}/${end - start + 1} bayt`);
      }
      await putChunk({ uploadUrl, bytes, start, size, contentType });
      // Canlılık: süpürücü bu denemeyi ölü sanmasın.
      await db.postPublication.updateMany({ where: { id: pub.id, status: "uploading" }, data: { error: null } });
    }

    // Baytlar gitti: işaret `uploadUri = null`, sonuç bir dakika sonra sorulur.
    await db.postPublication.updateMany({
      where: { id: pub.id, status: "uploading" },
      data: { uploadUri: null },
    });
    return scheduleTiktokCheck(pub.id);
  } catch (error) {
    if (!(error instanceof TikTokError)) throw error;
    if (error instanceof TikTokIncompleteChunkError) {
      // Bu gönderim bozuk ve dosya tamamlanmadan (201'den önce) fark edildi,
      // yani TikTok onu taslağa çevirmez. publish_id unutulur ki yeniden deneme
      // onu sormasın, temiz bir gönderim açsın. (Diğer geçici hatalarda
      // publish_id BİLEREK kalır: ulaşmış bir gönderime ikinci taslak açılmasın.)
      console.error(`[platform-upload] ${pub.id} TikTok parçası eksik:`, error.message);
      await db.postPublication.updateMany({
        where: { id: pub.id, status: "uploading" },
        data: { externalId: null, uploadUri: null },
      });
    }
    return handleTiktokError(pub, error);
  }
}

/** Durum sorusunu sonraya bırak: sırayı bırakır ki süpürücü de yeniden atabilsin. */
async function scheduleTiktokCheck(id: string): Promise<UploadOutcome> {
  await db.postPublication.updateMany({ where: { id, status: "uploading" }, data: { status: "claimed" } });
  // Atılamazsa satır `claimed` kalır; süpürücü 2 dk sonra yeniden atar.
  await enqueuePlatformUpload(id, { delaySeconds: TIKTOK_STATUS_DELAY_S });
  return "continue";
}

async function markTiktokDelivered(
  pub: Publication,
  clock: () => number,
  opts: { notify: boolean }
): Promise<UploadOutcome> {
  const published = await db.postPublication.updateMany({
    where: { id: pub.id, status: "uploading" },
    data: { status: "published", publishedAt: new Date(clock()), uploadUri: null, error: null },
  });
  if (published.count === 1) {
    await finishSlot(pub, { outcome: "published" });
    // Taslak açıklamasız geliyor; bildirim müşteriyi kopyalama ekranına götürür.
    if (opts.notify) await notifyClientUsers(pub.clientId, tiktokDraftPush({ postId: pub.postId, caption: pub.post.caption }));
  }
  return "published";
}

async function handleTiktokError(pub: Publication, error: TikTokError): Promise<UploadOutcome> {
  if (error.kind === "auth") {
    await markChannelRevoked(pub.clientId, "tiktok");
    return release(pub, "TikTok izni geri alınmış — video harcanmadı");
  }
  if (error.kind === "quota") {
    // Hesap düzeyinde ret (5 taslak sınırı, gönderim yasağı): sıradaki video da
    // aynı cevabı alırdı. Video harcanmaz (deneme sayılmaz), sonra yeniden aday.
    await db.postPublication.updateMany({
      where: { id: pub.id, status: "uploading" },
      data: { status: "failed", error: error.message, externalId: null, uploadUri: null },
    });
    await finishSlot(pub, {
      outcome: "empty",
      detail: "TikTok yeni taslak kabul etmedi (bekleyen taslak sınırı) — video harcanmadı",
    });
    return "quota";
  }
  if (error.kind === "permanent") return failPermanent(pub, error.message);
  return retryOrFail(pub, error.message);
}

/** Seçimi geri al: satır silinir, video havuza döner. */
async function release(pub: Publication, detail: string): Promise<UploadOutcome> {
  await db.postPublication.deleteMany({ where: { id: pub.id, status: "uploading" } });
  await finishSlot(pub, { outcome: "failed", detail });
  return "released";
}

async function failPermanent(pub: Publication, detail: string): Promise<UploadOutcome> {
  const updated = await db.postPublication.updateMany({
    where: { id: pub.id, status: "uploading" },
    data: { status: "failed_permanent", error: detail.slice(0, 500), attempts: { increment: 1 } },
  });
  await finishSlot(pub, { outcome: "failed", detail });
  if (updated.count === 1) {
    const label = PLATFORM_LABEL[pub.platform as ChannelPlatform];
    await notifyAgencyTeam(pub.client.agencyId, {
      agencyEmail: pub.client.agency.email,
      event: "platform_notice",
      clientName: pub.client.name,
      postRef: pub.post.caption.split("\n")[0].slice(0, 80) || "Video",
      publishError: `${label} videoyu kabul etmedi: ${detail}. Bu video ${label}'a bir daha gönderilmeyecek.`,
    }).catch((err) => console.error("[platform-upload] ajans bildirimi hatası:", err));
  }
  return "failed_permanent";
}

/** Geçici hata: deneme kaldıysa `claimed`a döner ve QStash yeniden dener (route 503). */
async function retryOrFail(pub: Publication, detail: string): Promise<UploadOutcome> {
  const attempts = pub.attempts + 1;
  if (attempts < MAX_PUBLICATION_ATTEMPTS) {
    await db.postPublication.updateMany({
      where: { id: pub.id, status: "uploading" },
      data: { status: "claimed", attempts, error: detail.slice(0, 500) },
    });
    return "retry";
  }
  await db.postPublication.updateMany({
    where: { id: pub.id, status: "uploading" },
    data: { status: "failed", attempts, error: detail.slice(0, 500) },
  });
  await finishSlot(pub, { outcome: "failed", detail });
  // Video bu platforma bir daha seçilmez (`openOnPlatform`). Bu dal eskiden
  // sessizdi: 2026-12-20/21'de TikTok'un her yüklemesi burada bitti ve bir gün
  // kimse fark etmedi. Uyarı operatöre gider (ajansa giden `failPermanent`
  // bildiriminden ayrı); anahtar hatadan türer ki aynı hata tek mail olsun
  // (`publish-post.ts`teki desen).
  const label = PLATFORM_LABEL[pub.platform as ChannelPlatform];
  await sendAlert(
    `platform-upload:failed:${pub.platform}:${detail.slice(0, 80)}`,
    `${label} yüklemesi ${MAX_PUBLICATION_ATTEMPTS} denemede başarısız`,
    {
      postId: pub.postId,
      detail: detail.slice(0, 300),
      etki: `Video ${label}'a bir daha seçilmez; sebep sistemse satırın attempts'ı sıfırlanmalı.`,
    }
  );
  return "failed";
}

async function finishSlot(
  pub: Pick<Publication, "clientId" | "slotAt" | "postId" | "platform">,
  data: { outcome: "published" | "failed" | "empty"; detail?: string }
): Promise<void> {
  try {
    await finishSlotRun(pub.clientId, pub.slotAt, { ...data, postId: pub.postId }, "video", pub.platform);
  } catch (error) {
    console.error("[platform-upload] SlotRun yazılamadı:", (error as Error).name);
  }
}

// ─── Süpürücü ──────────────────────────────────────────────────────────────

/** Bayat SlotRun eşiği: pencere + bir işçi ömrü. */
const ORPHAN_PLATFORM_RUN_MS = 2 * SLOT_WINDOW_MS;

/**
 * Kaybolan mesajları ve ölen denemeleri toparlar; tick sonunda ve günlük
 * cron'da çağrılır. Throw etmez.
 *   • `claimed` 2 dk'dan eski → işçi yeniden atılır (10 dk'lık kovayla tekil).
 *   • `uploading` 6 dk'dan sessiz → `claimed`a çekilip yeniden atılır;
 *     işçi `uploadUri`dan kaldığı yere bakar.
 *   • YouTube/TikTok SlotRun'ı sonuçsuz kaldıysa yayın kaydından kapatılır.
 */
export async function sweepPlatformUploads(now: Date = new Date()): Promise<number> {
  let touched = 0;
  try {
    const bucket = Math.floor(now.getTime() / (10 * 60_000));
    const stale = await db.postPublication.findMany({
      where: {
        OR: [
          { status: "claimed", updatedAt: { lt: new Date(now.getTime() - STALE_CLAIMED_MS) } },
          { status: "uploading", updatedAt: { lt: new Date(now.getTime() - STALE_UPLOADING_MS) } },
        ],
      },
      select: { id: true, status: true, updatedAt: true },
      take: 20,
    });
    for (const row of stale) {
      if (row.status === "uploading") {
        const back = await db.postPublication.updateMany({
          where: { id: row.id, status: "uploading", updatedAt: row.updatedAt },
          data: { status: "claimed" },
        });
        if (back.count !== 1) continue;
      }
      const queued = await enqueuePlatformUpload(row.id, { dedupeKey: `pub-${row.id}-${bucket}` });
      if (queued.queued) touched += 1;
    }
    touched += await closePlatformSlotRuns(now);
  } catch (error) {
    console.error("[platform-upload] süpürücü patladı:", (error as Error).name);
  }
  return touched;
}

async function closePlatformSlotRuns(now: Date): Promise<number> {
  const runs = await db.slotRun.findMany({
    where: {
      outcome: null,
      platform: { not: "instagram" },
      createdAt: { lte: new Date(now.getTime() - ORPHAN_PLATFORM_RUN_MS) },
    },
    select: { id: true, postId: true, platform: true },
    take: 50,
  });
  let closed = 0;
  for (const run of runs) {
    const pub = run.postId
      ? await db.postPublication.findUnique({
          where: { postId_platform: { postId: run.postId, platform: run.platform as Platform } },
          select: { status: true, error: true },
        })
      : null;
    if (pub && (pub.status === "claimed" || pub.status === "uploading")) continue;
    const outcome = pub?.status === "published" ? "published" : "failed";
    const detail =
      pub?.status === "published" ? null : (pub?.error ?? "Slot yarıda kaldı — sonuç yazılamadı");
    const result = await db.slotRun.updateMany({
      where: { id: run.id, outcome: null },
      data: { outcome, detail: detail ? detail.slice(0, 500) : null },
    });
    closed += result.count;
  }
  return closed;
}
