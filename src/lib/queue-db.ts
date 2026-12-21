import { Prisma, type Platform, type SlotKind, type SlotOutcome } from "@prisma/client";
import { db } from "@/lib/db";
import { SLOT_WINDOW_MS } from "@/lib/queue";
import type { PickCandidate } from "@/lib/platform-pick";
import { ORPHAN_SLOT_DETAIL, orphanSlotRunAction } from "@/lib/publish-recovery";

/**
 * Video kuyruğu (V4) — tick'in ve günlük özetin SİSTEM DÜZEYİ sorguları.
 *
 * `getScopedDb` BİLEREK kullanılmıyor: tick bir cron gibi oturumsuz koşuyor ve
 * işi tüm müşterilerin kuyruğunu gezmek (`findStuckVideoPublishes` ile aynı
 * istisna). Bunun yerine her sorgu `clientId` ile AÇIKÇA kapsamlanıyor — bir
 * müşterinin slotu için seçilen post başka müşterinin kuyruğundan gelemez,
 * çünkü seçim, kilit ve onay yazımının hepsi `clientId`yi koşula koyuyor.
 * Dışarıya (HTTP yanıtına) hiçbir müşteri verisi çıkmıyor; tick yalnızca sayı döner.
 */

/** Ayarı olan bütün müşteriler — duraklatılmışlar da (onlara `paused` satırı yazılır). */
export function findQueueClients() {
  return db.publishSettings.findMany({
    orderBy: { createdAt: "asc" },
    include: {
      client: {
        select: {
          id: true,
          name: true,
          email: true,
          agencyId: true,
          instagramUserId: true,
          instagramAccessToken: true,
          instagramTokenExpiry: true,
          agency: { select: { email: true } },
          // V13b — YouTube/TikTok saatleri ve bağlantı durumu (token tick'e gelmez).
          platformSchedules: { select: { platform: true, slots: true, days: true } },
          channels: { select: { platform: true, status: true, connectedAt: true } },
        },
      },
    },
  });
}

export type QueueClient = Awaited<ReturnType<typeof findQueueClients>>[number];

/**
 * Müşterinin `since`den sonraki SlotRun anları — `dueSlots`un "kaydı var"
 * filtresi. `kind` ŞART (V12): reklam saatinin satırı video slotunu "işlendi"
 * göstermesin, ya da tersi.
 */
export async function recentSlotRunTimes(
  clientId: string,
  since: Date,
  kind: SlotKind = "video",
  // V13: YouTube/TikTok slotu Instagram'ınkiyle aynı ana düşebilir; platform
  // süzülmezse biri ötekinin slotunu "işlendi" sayar.
  platform: Platform = "instagram"
): Promise<Date[]> {
  const runs = await db.slotRun.findMany({
    where: { clientId, slotAt: { gte: since }, kind, platform },
    select: { slotAt: true },
  });
  return runs.map((run) => run.slotAt);
}

/**
 * Slotu SAHİPLEN: `(clientId, slotAt)` INSERT'i. İki tick aynı slotu aynı anda
 * görürse yalnızca INSERT'i başaran devam eder; UNIQUE çakışması (`P2002`)
 * "başkası aldı" demek ve `false` döner. Önce-oku-sonra-yaz yapılmıyor —
 * yarışın tek hakemi veritabanı.
 *
 * `outcome` verilirse satır sonucuyla birlikte doğar (skipped/paused: iş yok).
 */
export async function claimSlotRun(
  clientId: string,
  slotAt: Date,
  init: { outcome?: SlotOutcome; detail?: string; kind?: SlotKind; platform?: Platform } = {}
): Promise<boolean> {
  try {
    await db.slotRun.create({
      data: {
        clientId,
        slotAt,
        kind: init.kind ?? "video",
        platform: init.platform ?? "instagram",
        outcome: init.outcome ?? null,
        detail: init.detail ?? null,
      },
    });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return false;
    }
    throw error;
  }
}

/** Slota seçilen postu işler — sonuç, yayının kendisi bitince yazılabilsin diye ÖNCE. */
export async function attachPostToSlotRun(
  clientId: string,
  slotAt: Date,
  postId: string,
  kind: SlotKind = "video",
  platform: Platform = "instagram"
): Promise<void> {
  await db.slotRun.updateMany({ where: { clientId, slotAt, kind, platform }, data: { postId } });
}

/**
 * Slot sonucunu yazar — yalnızca henüz yazılmamışsa (`outcome: null`).
 * Video yayını birden çok turda bitebildiği için sonucu `publish-post`un
 * sonuç kancası da yazabiliyor (bkz. `recordSlotOutcomeForPost`); hangisi
 * önce yazarsa o kalır, diğeri üzerine yazmaz.
 */
export async function finishSlotRun(
  clientId: string,
  slotAt: Date,
  data: { outcome: SlotOutcome; postId?: string | null; detail?: string | null },
  kind: SlotKind = "video",
  platform: Platform = "instagram"
): Promise<void> {
  await db.slotRun.updateMany({
    where: { clientId, slotAt, kind, platform, outcome: null },
    data: {
      outcome: data.outcome,
      ...(data.postId !== undefined ? { postId: data.postId } : {}),
      detail: data.detail ? data.detail.slice(0, 500) : null,
    },
  });
}

/**
 * Yayın sonucu (başarı/hata) belli olduğunda o postun açık SlotRun'ını kapatır.
 * `publish-post.ts`teki sonuç kancasından çağrılır: tick'in turunda bitmeyen
 * video (Instagram hâlâ işliyor) sonraki tick ya da günlük cron'da biter ve
 * slotun sonucu ancak o zaman bilinir.
 */
export async function recordSlotOutcomeForPost(
  postId: string,
  outcome: SlotOutcome,
  detail?: string | null
): Promise<void> {
  await db.slotRun.updateMany({
    // V13: aynı postun YouTube/TikTok slotu da açık olabilir; Instagram
    // yayınının sonucu onları kapatmamalı (sonuçlarını kendi işçileri yazar).
    where: { postId, outcome: null, platform: "instagram" },
    data: { outcome, detail: detail ? detail.slice(0, 500) : null },
  });
}

/** Yetim SlotRun eşiği: pencere + bayat-sahiplenme süresi kadar sessiz kalmış satır. */
export const ORPHAN_SLOT_RUN_MS = 2 * SLOT_WINDOW_MS;

/**
 * Sonucu hiç yazılmamış eski SlotRun'ları kapatır. Tick slotu sahiplenip
 * (`claimSlotRun`) sonucunu yazamadan ölürse satır `outcome: null` kalır ve
 * `dueSlots` onu "alınmış" saydığı için kimse bir daha bakmaz; panel o slotu
 * sonsuza dek "sürüyor" gösterir. Kararı `orphanSlotRunAction` verir;
 * `publishing`deki postun satırı beklemeye bırakılır.
 */
export async function closeOrphanSlotRuns(
  now: Date = new Date(),
  olderThanMs: number = ORPHAN_SLOT_RUN_MS
): Promise<number> {
  const runs = await db.slotRun.findMany({
    // V13: karar Instagram postunun `publishStatus`una bakıyor; YouTube/TikTok
    // satırlarının yetimliği yayın kaydından okunur (V13b).
    where: {
      outcome: null,
      platform: "instagram",
      createdAt: { lte: new Date(now.getTime() - olderThanMs) },
    },
    select: { id: true, outcome: true, createdAt: true, postId: true },
    take: 50,
  });
  if (runs.length === 0) return 0;

  const postIds = runs.flatMap((run) => (run.postId ? [run.postId] : []));
  const posts = await db.post.findMany({
    where: { id: { in: postIds } },
    select: { id: true, publishStatus: true },
  });
  const byId = new Map(posts.map((post) => [post.id, post]));

  let closed = 0;
  for (const run of runs) {
    const post = run.postId ? (byId.get(run.postId) ?? null) : null;
    if (orphanSlotRunAction(run, post, now, olderThanMs) !== "close") continue;
    // Koşullu: arada sonuç kancası yazdıysa onunki kalır (`finishSlotRun` deseni).
    const result = await db.slotRun.updateMany({
      where: { id: run.id, outcome: null },
      data: { outcome: "failed", detail: ORPHAN_SLOT_DETAIL },
    });
    closed += result.count;
  }
  return closed;
}

/** Müşterinin kuyruğu — `pickNext`in baktığı alanlar + e-postalar için caption/kare. */
export function loadQueue(clientId: string) {
  return db.post.findMany({
    where: { clientId, source: "portal", queuePosition: { not: null } },
    orderBy: [{ queuePosition: "asc" }, { id: "asc" }],
    select: {
      id: true,
      queuePosition: true,
      captionStatus: true,
      status: true,
      publishStatus: true,
      caption: true,
      frameKeys: true,
    },
  });
}

export type QueuePost = Awaited<ReturnType<typeof loadQueue>>[number];

/**
 * V13 — müşteri başına seçim kilidi. "Bu video bugün başka platforma gitti mi"
 * sorusu ile sahiplenme arasında başka bir tick (aynı ana düşen YouTube/TikTok
 * slotu, eşzamanlı takip) araya girerse iki platform aynı gün aynı videoyu
 * alırdı. Satır kilidi yetmiyor: soru "hangi satır" değil "bu müşterinin
 * bugünkü dağılımı". Transaction kapsamlı advisory lock commit'te kendiliğinden
 * bırakılır; ağ koparsa da Postgres oturumla birlikte düşürür, takılı kalmaz.
 */
export function withClientPickLock<T>(
  clientId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${clientId}))`;
    return fn(tx);
  });
}

/**
 * V13b — videoyu bir platformun slotuna ayırır: `PostPublication(claimed)`.
 * UNIQUE `(postId, platform)` hakem: aynı video aynı platforma iki kez
 * ayrılamaz. Geçici hatayla `failed` kalmış (deneme hakkı olan) satır yeni
 * slota yeniden ayrılır; `uploadUri` korunur, işçi oradan devam etmeyi dener.
 * `null` = başkası aldı ya da bu platformda artık aday değil.
 *
 * Bu fonksiyon HİÇBİR sorgusunun hata vermesine izin vermez: transaction
 * içinde koşuyor ve Postgres'te tek bir hatalı sorgu transaction'ın geri
 * kalanını iptal eder (25P02). Eski hâli önce `create` deneyip P2002'yi JS'te
 * yutuyordu; ardından gelen `updateMany` iptal edilmiş transaction'a çarpıp
 * müşterinin bütün tick'ini düşürdü (2026-12-21 15:00, yeniden açılacak satırın
 * prod'daki ilk görülüşü). Bu yüzden sıra: önce koşullu yeniden açma, sonra
 * çakışmada sessizce hiçbir şey yapmayan ekleme (`ON CONFLICT DO NOTHING`).
 */
export async function claimPublication(
  tx: Prisma.TransactionClient,
  input: { postId: string; clientId: string; platform: Platform; slotAt: Date; maxAttempts: number }
): Promise<string | null> {
  const reopened = await tx.postPublication.updateMany({
    where: {
      postId: input.postId,
      platform: input.platform,
      status: "failed",
      attempts: { lt: input.maxAttempts },
    },
    data: { status: "claimed", slotAt: input.slotAt, error: null },
  });
  if (reopened.count !== 1) {
    // Satır yoksa eklenir; varsa (başkası aldı, deneme hakkı bitti ya da
    // yayında) eklenmez ve `null` döner — UNIQUE hakem olmaya devam ediyor.
    const created = await tx.postPublication.createMany({
      data: [{ postId: input.postId, clientId: input.clientId, platform: input.platform, slotAt: input.slotAt }],
      skipDuplicates: true,
    });
    if (created.count !== 1) return null;
  }
  const row = await tx.postPublication.findUniqueOrThrow({
    where: { postId_platform: { postId: input.postId, platform: input.platform } },
    select: { id: true },
  });
  return row.id;
}

/**
 * V13b — `[from, to)` aralığında ayrılmış/yüklenmiş YouTube videosu sayısı
 * (tüm müşteriler). Kota proje başına olduğu için müşteri süzgeci yok.
 */
export function countPlatformUploads(platform: Platform, from: Date, to: Date): Promise<number> {
  return db.postPublication.count({
    where: {
      platform,
      status: { in: ["claimed", "uploading", "published"] },
      slotAt: { gte: from, lt: to },
    },
  });
}

/**
 * V13 — `pickForPlatform`in adayları: kuyruktaki videolar ve arşiv, her
 * platformdaki yayın kayıtlarıyla. Dosyası silinmiş, çıkmış video baştan
 * elenir (tekrar adayı olamaz) — yoksa geçmişteki yüzlerce yayın her slotta
 * yeniden okunurdu.
 */
export async function loadPickCandidates(
  clientId: string,
  client: Prisma.TransactionClient = db
): Promise<(PickCandidate & { status: QueuePost["status"] })[]> {
  const rows = await client.post.findMany({
    where: {
      clientId,
      source: "portal",
      isAd: false,
      OR: [{ queuePosition: { not: null } }, { isArchive: true }],
      AND: [{ OR: [{ publishStatus: "idle" }, { videoKey: { not: null } }] }],
    },
    select: {
      id: true,
      isArchive: true,
      queuePosition: true,
      archivePosition: true,
      createdAt: true,
      captionStatus: true,
      status: true,
      publishStatus: true,
      slotAt: true,
      publishedAt: true,
      videoKey: true,
      publications: {
        select: { platform: true, status: true, slotAt: true, publishedAt: true, attempts: true },
      },
    },
  });
  return rows.map(({ videoKey, ...row }) => ({ ...row, hasFile: videoKey !== null }));
}

/**
 * Bir sahiplenmenin "bayat" sayılacağı süre. Pencereden (1 saat) uzun: aynı
 * pencere içindeki iki slot aynı postu asla birlikte sahiplenemez.
 */
const POST_CLAIM_STALE_MS = 2 * SLOT_WINDOW_MS;

/**
 * Postu bu slota sahiplen (`slotAt` yazımı) — koşullu UPDATE.
 *
 * Neden `SlotRun` yetmiyor: o tablo AYNI slotun iki kez işlenmesini engelliyor.
 * İki FARKLI slot (ör. 19:00 ve 19:30, iki tick eşzamanlı) aynı `pickNext`
 * sonucunu görürse ikisi de aynı postu seçer; yayın kilidi çift yayını
 * engeller ama ikinci slot videosuz kalır ve "yayınlandı" diye yanlış kayıt
 * düşerdi. Kaybeden taraf burada `false` alır ve sıradakini seçer.
 *
 * `slotAt` dolu ama eski bir post (ör. hatadan sonra portaldan "tekrar dene"
 * ile `idle`a dönmüş) yeniden sahiplenilebilir; eşik `POST_CLAIM_STALE_MS`.
 */
export async function claimPostForSlot(
  input: {
    clientId: string;
    postId: string;
    slotAt: Date;
    now: Date;
  },
  client: Prisma.TransactionClient = db
): Promise<boolean> {
  const staleBefore = new Date(input.now.getTime() - POST_CLAIM_STALE_MS);
  const result = await client.post.updateMany({
    where: {
      id: input.postId,
      clientId: input.clientId,
      source: "portal",
      publishStatus: "idle",
      OR: [{ slotAt: null }, { slotAt: { lt: staleBefore } }],
    },
    data: { slotAt: input.slotAt },
  });
  return result.count === 1;
}

/**
 * `ApprovalAudit.ip` ZORUNLU bir alan ve karar bir insandan gelmediği için
 * gerçek bir IP yok. Boş bırakmak ya da sahte bir IP yazmak kaydı yalana
 * çevirirdi; sabit "system" hem "bunu makine verdi" diyor hem de IP gibi
 * görünmediği için panelde bir kişiyle karıştırılmıyor (K3).
 */
export const AUTO_APPROVAL_IP = "system";

/**
 * Onay KAPALIYKEN sırası gelen videoyu onaylar (K3). Koşullu UPDATE
 * (`status: pending`) + audit aynı transaction'da — onay yolundaki desenin
 * aynısı. `false` = post artık bekleyen değil (ör. müşteri o sırada reddetti);
 * çağıran yayın denemez, yayın kilidinin önündeki onay kontrolü de zaten
 * reddeder.
 */
export async function autoApprovePost(clientId: string, postId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const result = await tx.post.updateMany({
      where: { id: postId, clientId, status: "pending" },
      data: { status: "approved" },
    });
    if (result.count === 0) return false;
    await tx.approvalAudit.create({
      data: { postId, action: "auto_approved", ip: AUTO_APPROVAL_IP },
    });
    return true;
  });
}

/**
 * Container'ı açılmış ama yayını bitmemiş PORTAL videoları. Günlük cron'un
 * "takılı" dalından (10 dk) farkı: bir dakikalık container'ları da alır —
 * portal postunun onay sayfasında yoklayan bir tarayıcı yok.
 *
 * `openedBefore` neden hâlâ var: container'ı açan fonksiyon (eşzamanlı başka
 * bir tick) en fazla `maxDuration` = 60 sn yaşar ve o süre boyunca aynı
 * container'ı kendisi yokluyor olabilir. Daha tazesine dokunmak iki yoklayıcı,
 * iki `media_publish` denemesi demek; 60 sn sonra açan fonksiyonun öldüğü kesin.
 */
/**
 * Hâlâ Instagram'ın işlediği portal videolarının container açılış anları —
 * tick'in "takip uyandırması kurayım mı" kararı (`followUpDecision`) için.
 * `findPortalPublishingPosts`tan farkı tazelik eşiği olmaması: bu turda
 * açılan container da takip ister, onu yoklayacak başka bir tick yok.
 */
export async function publishingContainerTimes(): Promise<Date[]> {
  const rows = await db.post.findMany({
    where: {
      source: "portal",
      publishStatus: "publishing",
      igContainerId: { not: null },
      containerAt: { not: null },
    },
    select: { containerAt: true },
  });
  return rows.flatMap((row) => (row.containerAt ? [row.containerAt] : []));
}

// ─── V11: kurulmuş uyandırmalar (`QueueWake`) ───────────────────────────────

/**
 * Uyandırma saatlerini hesaplamaya yeten alanlar — `findQueueClients`in token
 * ve müşteri bilgisini taşımayan hafif hâli. Duraklatılmışlar da dahil (bkz.
 * `desiredWakeTimes`).
 */
export function findQueueSchedules() {
  return db.publishSettings.findMany({
    select: {
      clientId: true,
      slots: true,
      timezone: true,
      days: true,
      paused: true,
      adsEnabled: true,
      adSlot: true,
      client: {
        select: {
          platformSchedules: { select: { platform: true, slots: true, days: true } },
          channels: { select: { platform: true, status: true } },
        },
      },
    },
  });
}

/** `from` ve sonrasındaki kurulmuş uyandırmalar. */
export function listWakesFrom(from: Date) {
  return db.queueWake.findMany({ where: { at: { gte: from } }, orderBy: { at: "asc" } });
}

/**
 * Uyandırma anını SAHİPLEN — `claimSlotRun` ile aynı desen. İki senkron aynı
 * anda koşarsa (ayar kaydı + günlük cron) yalnızca INSERT'i başaran QStash'e
 * mesaj atar; `false` = başkası kurdu.
 */
export async function claimWake(at: Date): Promise<boolean> {
  try {
    await db.queueWake.create({ data: { at } });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return false;
    }
    throw error;
  }
}

export async function setWakeMessageId(at: Date, messageId: string): Promise<void> {
  await db.queueWake.updateMany({ where: { at }, data: { messageId } });
}

export async function deleteWake(at: Date): Promise<void> {
  await db.queueWake.deleteMany({ where: { at } });
}

/** Teslim edilmiş (geçmiş) uyandırma kayıtlarını budar; sayıyı döner. */
export async function pruneWakesBefore(before: Date): Promise<number> {
  const result = await db.queueWake.deleteMany({ where: { at: { lt: before } } });
  return result.count;
}

export function findPortalPublishingPosts(take: number, openedBefore: Date) {
  return db.post.findMany({
    where: {
      source: "portal",
      publishStatus: "publishing",
      igContainerId: { not: null },
      containerAt: { lte: openedBefore },
    },
    orderBy: { containerAt: "asc" },
    take,
    select: { id: true },
  });
}

// ─── V12: reklam görselleri (K36) ───────────────────────────────────────────
//
// Reklam `isAd: true` + `queuePosition: null` bir portal postu; video
// kuyruğunun sorgularına (yukarıdakiler `queuePosition`a bakıyor) girmez.
// Kapsam yine `clientId` ile AÇIK (dosya başındaki gerekçe).

/** Reklam havuzu — `pickNextAd`in baktığı alanlar. Taslaklar dahil değil. */
export function loadAdPool(clientId: string) {
  return db.post.findMany({
    where: { clientId, source: "portal", isAd: true, status: { not: "draft" } },
    select: {
      id: true,
      status: true,
      publishStatus: true,
      createdAt: true,
      sourceName: true,
      adPosition: true,
    },
  });
}

/**
 * Yayına seçilebilir reklam sayısı, müşteri başına — uyandırma senkronunun
 * "bu müşterinin reklam saatini kurayım mı" sorusu. Havuzu boş müşteri için
 * günlük reklam uyandırması kurmak Neon compute'unu boşuna açardı (K32).
 * Kural `isAdEligible` ile aynı (idle + pending/approved).
 */
export async function eligibleAdCounts(): Promise<Map<string, number>> {
  const rows = await db.post.groupBy({
    by: ["clientId"],
    where: {
      source: "portal",
      isAd: true,
      publishStatus: "idle",
      status: { in: ["pending", "approved"] },
    },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.clientId, row._count._all]));
}

/**
 * Son reklamdan beri yayınlanan portal VİDEOSU sayısı. `publishedAt`
 * üzerinden: yayın anı, sıralaması değişebilen kuyruktan bağımsız tek gerçek.
 */
export function countPublishedVideosSince(clientId: string, from: Date): Promise<number> {
  return db.post.count({
    where: {
      clientId,
      source: "portal",
      isAd: false,
      publishStatus: "published",
      publishedAt: { gt: from },
    },
  });
}

/**
 * Reklamı bu reklam saatine sahiplen — `claimPostForSlot`un reklam ikizi.
 * `SlotRun(kind: ad)` aynı reklam saatinin iki kez işlenmesini, bu da aynı
 * reklamın iki FARKLI saatte (ör. ayar değişikliği günü) birlikte
 * sahiplenilmesini engeller. Reklam tek seferlik olduğu için bayatlama eşiği
 * yok: `slotAt` dolu reklam bir daha sahiplenilmez; "tekrar dene" onu boşaltır.
 */
export async function claimAdForSlot(input: {
  clientId: string;
  postId: string;
  slotAt: Date;
}): Promise<boolean> {
  const result = await db.post.updateMany({
    where: {
      id: input.postId,
      clientId: input.clientId,
      source: "portal",
      isAd: true,
      publishStatus: "idle",
      slotAt: null,
    },
    data: { slotAt: input.slotAt },
  });
  return result.count === 1;
}

/**
 * Reklamı yayına hazırlar, tek transaction'da: boş caption'a varsayılan metin
 * ve `pending → approved` + `ApprovalAudit(auto_approved)` (K33 deseni —
 * yayın kilidi `status: approved` şart koşuyor). Caption yayından ÖNCE
 * yazılıyor ki geçmişte ve e-postada gerçekten yayınlanan metin görünsün;
 * varsayılan metin sonradan değişse de.
 *
 * `false` = yayınlanmamalı: reklam silinmiş/durumu değişmiş ya da elde hiç
 * metin yok (açılış doğrulaması bunu engelliyor, ama elle bozulmuş satır
 * Instagram'a boş caption'la gitmesin).
 */
export async function prepareAdForPublish(
  clientId: string,
  postId: string,
  defaultCaption: string | null
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const post = await tx.post.findFirst({
      where: { id: postId, clientId, isAd: true, publishStatus: "idle" },
      select: { caption: true, status: true },
    });
    if (!post || (post.status !== "pending" && post.status !== "approved")) return false;
    const caption = post.caption.trim() || defaultCaption?.trim() || "";
    if (!caption) return false;

    // Koşul okunan durumu taşıyor: arada değiştiyse yazım tutmaz.
    const result = await tx.post.updateMany({
      where: { id: postId, clientId, status: post.status, publishStatus: "idle" },
      data: { caption, status: "approved" },
    });
    if (result.count === 0) return false;
    if (post.status === "pending") {
      await tx.approvalAudit.create({
        data: { postId, action: "auto_approved", ip: AUTO_APPROVAL_IP },
      });
    }
    return true;
  });
}

/**
 * Sayacı yeni tura alır (reklam yayınlandı ya da sayaç hiç kurulmamıştı).
 * Koşullu: beklenen `adCountFrom` hâlâ yerindeyse yazar — iki yazım
 * (eşzamanlı tick, aynı anda ayar kaydı) yarışırsa hedef iki kez çekilmez,
 * sayaç iki kez sıfırlanmaz.
 */
export async function advanceAdCounter(input: {
  clientId: string;
  expectedFrom: Date | null;
  now: Date;
  nextAfter: number;
}): Promise<boolean> {
  const result = await db.publishSettings.updateMany({
    where: { clientId: input.clientId, adCountFrom: input.expectedFrom },
    data: { adCountFrom: input.now, adNextAfter: input.nextAfter },
  });
  return result.count === 1;
}

/**
 * Yayına hiç girmemiş reklamın sahiplenmesini geri bırakır. `claimAdForSlot`
 * `slotAt: null` şart koştuğu için bırakılmayan reklam havuzda "sırada"
 * görünüp bir daha hiçbir reklam saatine seçilemezdi. Yalnızca bu saatin
 * sahiplenmesi ve hâlâ `idle` ise (yayın kilidine girmiş reklama dokunulmaz).
 */
export async function releaseAdClaim(clientId: string, postId: string, slotAt: Date): Promise<void> {
  await db.post.updateMany({
    where: { id: postId, clientId, isAd: true, slotAt, publishStatus: "idle" },
    data: { slotAt: null },
  });
}
