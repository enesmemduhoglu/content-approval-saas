import { NextResponse } from "next/server";
import { sendAlert } from "@/lib/alerts";
import { notifyAgencyTeam } from "@/lib/agency-notify";
import { dueAdSlots, pickNextAd, rollGap, videosUntilAd } from "@/lib/ads";
import {
  portalUrl,
  queueRecipient,
  sendAdPoolEmptyEmail,
  sendSlotEmptyEmail,
  type SlotEmptyReason,
} from "@/lib/email-queue";
import { isInstagramTokenExpired, isPublishTarget } from "@/lib/instagram-token";
import { publishApprovedPost, recoverInterruptedPublishes, resumePublish } from "@/lib/publish-post";
import { notifyClientUsers } from "@/lib/push";
import { adPoolEmptyPush, slotEmptyPush } from "@/lib/push-messages";
import { authorizeQueueRequest } from "@/lib/qstash";
import { retentionDue, runMediaRetention, type MediaRetentionStats } from "@/lib/media-retention";
import { reportCrash } from "@/lib/db-health";
import { followUpDecision, parseWakeKind, scheduleFollowUp } from "@/lib/queue-wake";
import { SLOT_LOOKBACK_MS, SLOT_WINDOW_MS, dueSlots } from "@/lib/queue";
import { MAX_PUBLICATION_ATTEMPTS, pickForPlatform } from "@/lib/platform-pick";
import { activePlatformSchedules, youtubeQuotaWindow, type ActiveSchedule } from "@/lib/platform-schedule";
import { sweepPlatformUploads } from "@/lib/platform-upload";
import { enqueuePlatformUpload } from "@/lib/qstash";
import { youtubeDailyLimit } from "@/lib/youtube";
import { TIKTOK_PENDING_SHARE_LIMIT } from "@/lib/tiktok";
import {
  advanceAdCounter,
  attachPostToSlotRun,
  autoApprovePost,
  claimAdForSlot,
  claimPostForSlot,
  claimPublication,
  countClientPlatformUploads,
  countPlatformUploads,
  claimSlotRun,
  closeOrphanSlotRuns,
  countPublishedVideosSince,
  findPortalPublishingPosts,
  findQueueClients,
  finishSlotRun,
  loadAdPool,
  loadPickCandidates,
  prepareAdForPublish,
  publishingContainerTimes,
  releaseAdClaim,
  recentSlotRunTimes,
  withClientPickLock,
  type QueueClient,
} from "@/lib/queue-db";

/**
 * Video kuyruğu (V4) — slot tabanlı yayın tick'i. V11'den (K32) beri periyodik
 * DEĞİL: QStash bir slotun saati geldiğinde tek seferlik mesajla çağırır
 * (`queue-wake.ts`), bitmemiş iş kalırsa tick kendine kısa bir takip mesajı
 * kurar. Elle/yedek çağrı `Bearer CRON_SECRET` ile; gövdesiz istek slot sayılır.
 *
 * Her müşteri için (README §5):
 *   1. `paused` → vadesi gelen slotlara `SlotRun(paused)`, yayın yok.
 *   2. Penceresi (1 saat) kaçmış slot → `SlotRun(skipped)`, yayın yok (K8).
 *   3. Vadesi gelen slot → `SlotRun` INSERT; UNIQUE çakışması = başka tick aldı.
 *   4. `pickNext` → yoksa `empty` + e-posta.
 *   5. Koşullu `pending → approved` + `ApprovalAudit(auto_approved)` — portalda
 *      müşteri onayı yok (K33), kararı kuyruk verir.
 *   6. `publishApprovedPost` (throw etmez, kendi kilidi ve onay kontrolü var).
 * Video slotlarından SONRA reklam saati (V12, K36): son reklamdan beri yeterince
 * video yayınlandıysa havuzdaki sıradaki görsel ek post olarak çıkar.
 * Ardından `publishing`de kalmış portal videoları `resumePublish` ile ilerletilir.
 * Slot uyandırmasında son iş R2 temizliği (V9, `media-retention.ts`); takipte yok.
 *
 * ─── Zaman bütçesi ──────────────────────────────────────────────────────────
 * Tek bir video yayını ~30 sn yoklama (`IG_VIDEO_BUDGET_MS`) + container açma +
 * media_publish sürebiliyor; fonksiyon tavanı 60 sn. Yeni bir yayın ya da
 * devam ettirme yalnızca `START_DEADLINE_MS` dolmadan BAŞLATILIR; başlamayan
 * slotun `SlotRun` satırı hiç yazılmaz ve tick 60 sn sonrasına takip
 * uyandırması kurar (hâlâ pencerenin içinde); takip onu yeniden görür.
 * Yarıda kesilen bir iş kalmaz.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Bundan sonra hiçbir yeni iş başlamaz (ucuz satırlar dahil). */
const TIME_BUDGET_MS = 50_000;
/**
 * Yeni bir YAYIN ya da devam ettirme bu süre dolmadan başlamalı: 20 sn + ~35 sn
 * worst-case yayın = 55 sn, 60 sn tavanının altında.
 */
const START_DEADLINE_MS = 20_000;
/** Tek tick'te devam ettirilecek azami video sayısı. */
const RESUME_LIMIT = 5;
/** Aynı slot için yarışta kaybedilen post seçiminden sonra kaç kez yeniden seçilir. */
const PICK_ATTEMPTS = 3;

type Stats = {
  clients: number;
  published: number;
  publishing: number;
  failed: number;
  empty: number;
  skipped: number;
  paused: number;
  /** Başka bir tick'in aldığı slotlar. */
  lost: number;
  /** Bütçe dolduğu için sonraki tick'e bırakılan slotlar. */
  deferred: number;
  resumed: number;
  /** Yarıda kesilip `failed`a çekilen yayınlar + kapatılan yetim SlotRun'lar. */
  recovered: number;
  /** V12 — reklam saatinde yayınlanan / yayınlanamayan reklam görselleri. */
  adPublished: number;
  adFailed: number;
  /** V13b — YouTube/TikTok slotunda seçilip yükleme işçisine bırakılan videolar. */
  platformQueued: number;
};

export async function POST(request: Request) {
  return handle(request);
}

/** Yedek tetikleyici (cron-job.org) GET atabilsin diye; kapı aynı. */
export async function GET(request: Request) {
  return handle(request);
}

async function handle(request: Request) {
  // Ham gövde imzanın parçası — JSON'a çevrilmeden ÖNCE okunmalı (qstash.ts).
  const rawBody = await request.text();
  if (!(await authorizeQueueRequest(request, rawBody))) {
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }
  // Gövde imzalı (ya da CRON_SECRET'lı istekten) — güvenilir.
  const kind = parseWakeKind(rawBody);

  const start = Date.now();
  const now = new Date();
  const elapsed = () => Date.now() - start;
  const stats: Stats = {
    clients: 0,
    published: 0,
    publishing: 0,
    failed: 0,
    empty: 0,
    skipped: 0,
    paused: 0,
    lost: 0,
    deferred: 0,
    resumed: 0,
    recovered: 0,
    adPublished: 0,
    adFailed: 0,
    platformQueued: 0,
  };
  // Bu tick'te yayını başlatılan postlar: az önce 30 sn yoklandılar, aynı turda
  // tekrar yoklamak yalnızca bütçe yer.
  const touched = new Set<string>();

  try {
    const clients = await findQueueClients();
    stats.clients = clients.length;

    for (const settings of clients) {
      if (elapsed() > TIME_BUDGET_MS) break;
      // Müşteri başına yutulur: birinin DB/e-posta hatası diğerlerinin
      // slotunu kaçırtmamalı.
      try {
        await processClient(settings, now, stats, touched, elapsed);
      } catch (error) {
        console.error(`[queue:tick] müşteri ${settings.clientId} işlenemedi:`, error);
        await sendAlert("queue:tick:client", "Kuyruk tick'i bir müşteride patladı", {
          clientId: settings.clientId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Yarıda kesilmiş yayınlar (2026-11-01): kilidi alıp sonucunu yazamadan
    // ölen çağrının postu hiçbir yoldan ilerlemiyor. Slot işinden SONRA —
    // yayın her zaman önce gelir — ve kendi try'ında: kurtarma patlarsa tur
    // "çöktü" sayılmasın. Sıra önemli: önce post `failed`a çekilir (sonuç
    // kancası SlotRun'ını gerçek nedenle kapatır), sonra kalan yetimler.
    try {
      stats.recovered += await recoverInterruptedPublishes(new Date());
      stats.recovered += await closeOrphanSlotRuns(new Date());
      // V13b: kaybolan yükleme mesajları ve ölen denemeler (kendi içinde throw etmez).
      stats.recovered += await sweepPlatformUploads(new Date());
    } catch (error) {
      console.error("[queue:tick] yarıda kalan yayınlar kurtarılamadı:", error);
    }

    // Instagram'ın hâlâ işlediği videolar. Günlük cron'un "takılı" dalından
    // (10 dk) farkı bir dakikalık container'ları da almak: portal postunun onay
    // sayfasında yoklayan bir tarayıcı yok, beklemek yalnızca yayını geciktirir.
    // Bir dakikadan tazesi alınmaz: onu açan (eşzamanlı) tick hâlâ yokluyor olabilir.
    const publishing = await findPortalPublishingPosts(
      RESUME_LIMIT,
      new Date(Date.now() - maxDuration * 1000)
    );
    for (const post of publishing) {
      if (touched.has(post.id)) continue;
      if (elapsed() > START_DEADLINE_MS) break;
      try {
        const outcome = await resumePublish(post.id);
        stats.resumed += 1;
        if (outcome.publishStatus === "published") stats.published += 1;
        else if (outcome.publishStatus === "failed") stats.failed += 1;
        // Sonuç e-postası ve SlotRun sonucu `publish-post`un kancasında.
      } catch (error) {
        console.error(`[queue:tick] ${post.id} devam ettirilemedi:`, error);
      }
    }

    // Bitmemiş iş için takip: eskiden 5 dakikalık döngü kendiliğinden
    // geliyordu, artık kimse gelmiyor. Kendi try'ında — yayın yapılmış bir
    // turu takip kurulamadı diye "çöktü"ye çevirmemeli.
    let followUp: number | null = null;
    try {
      followUp = followUpDecision(stats, await publishingContainerTimes(), new Date());
      if (followUp !== null) {
        await scheduleFollowUp(followUp, stats.deferred > 0 ? "deferred" : "publishing");
      }
    } catch (error) {
      console.error("[queue:tick] takip kararı verilemedi:", error);
    }

    // V9 depolama temizliği: slot uyandırmasında, yayın işleri bittikten SONRA
    // ve yalnızca bütçe varken — yayın her zaman önce gelir, temizlik
    // bekleyebilir. Günlük cron da aynı işi emniyet ağı olarak çağırıyor.
    let retention: MediaRetentionStats | undefined;
    if (retentionDue(kind) && elapsed() < START_DEADLINE_MS) {
      retention = await runMediaRetention(now);
    }

    // Yanıt yalnızca SAYI taşır — caption/müşteri bilgisi QStash loglarına düşmesin.
    return NextResponse.json({
      ok: true,
      ...stats,
      ...(followUp !== null ? { followUp } : {}),
      ...(retention ? { retention } : {}),
    });
  } catch (error) {
    console.error("[queue:tick] tick çöktü:", error);
    await reportCrash("queue:tick:crash", "Kuyruk tick'i beklenmeyen hatayla çöktü", error);
    return NextResponse.json({ ok: false, error: "tick çöktü" }, { status: 500 });
  }
}

async function processClient(
  settings: QueueClient,
  now: Date,
  stats: Stats,
  touched: Set<string>,
  elapsed: () => number
): Promise<void> {
  const { client } = settings;
  // Pencere + geriye bakış kadar eski kayıtlar yeter; `dueSlots` daha eskisini üretmez.
  const since = new Date(now.getTime() - SLOT_LOOKBACK_MS - SLOT_WINDOW_MS);
  const runs = await recentSlotRunTimes(client.id, since);
  const due = dueSlots(settings, now, runs);

  for (const slot of due) {
    if (elapsed() > TIME_BUDGET_MS) {
      stats.deferred += 1;
      continue;
    }

    // Duraklatılmışken de satır yazılır: "o gün neden yayın olmadı" sorusunun
    // cevabı SlotRun'da dursun, duraklatma kalkınca eski slotlar da art arda
    // yayına girmesin.
    if (settings.paused) {
      if (await claimSlotRun(client.id, slot.slotAt, { outcome: "paused" })) stats.paused += 1;
      continue;
    }

    if (slot.action === "skip") {
      const claimed = await claimSlotRun(client.id, slot.slotAt, {
        outcome: "skipped",
        detail: "Slot penceresi kaçırıldı (1 saatten geç görüldü)",
      });
      if (claimed) stats.skipped += 1;
      continue;
    }

    // Yayın bütçeye sığmayacaksa slot SAHİPLENİLMEDEN bırakılır: `deferred`
    // sayılır, tick sonunda 60 sn'lik takip kurulur ve takip onu yeniden görür.
    if (elapsed() > START_DEADLINE_MS) {
      stats.deferred += 1;
      continue;
    }
    if (!(await claimSlotRun(client.id, slot.slotAt))) {
      stats.lost += 1;
      continue;
    }
    await runSlot(settings, slot.slotAt, now, stats, touched);
  }

  // V13b — YouTube/TikTok slotları Instagram'dan SONRA: aynı ana düşerlerse
  // Instagram önce seçer, ötekiler "bugün Instagram'a gitti" kaydını görür.
  for (const schedule of activePlatformSchedules(settings.client)) {
    await processPlatformSlots(settings, schedule, now, stats, elapsed);
  }

  // Video slotlarından SONRA: aynı tick'te ikisi de vadeliyse video önce
  // yayınlanır ve reklam sayacı onu da sayar. Reklam ek paylaşım — kendi
  // try'ı yok, müşteri başına sarmalayıcı yeterli; video zaten bitti.
  await processAdSlot(settings, now, stats, touched, elapsed);
}

/**
 * V13b — bir platformun (YouTube) vadesi gelen slotları. Yükleme BURADA
 * yapılmaz: video seçilir, `PostPublication(claimed)` yazılır ve işçi
 * (`/api/platform/upload/[id]`, 300 sn) QStash ile tetiklenir — tick'in 60
 * sn bütçesi bir yüklemeye yetmez. Seçim Instagram'la aynı müşteri kilidi
 * altında (`withClientPickLock`): aynı gün aynı video iki platforma gitmesin.
 */
async function processPlatformSlots(
  settings: QueueClient,
  schedule: ActiveSchedule,
  now: Date,
  stats: Stats,
  elapsed: () => number
): Promise<void> {
  const { client } = settings;
  const { platform } = schedule;
  const since = new Date(now.getTime() - SLOT_LOOKBACK_MS - SLOT_WINDOW_MS);
  const runs = await recentSlotRunTimes(client.id, since, "video", platform);
  // Bağlanmadan önceki slotlar için "kaçırıldı" satırı yazılmasın.
  const createdAt = schedule.connectedAt ?? settings.createdAt;
  const due = dueSlots(
    { slots: schedule.slots, timezone: settings.timezone, days: schedule.days, createdAt },
    now,
    runs
  );

  for (const slot of due) {
    if (elapsed() > TIME_BUDGET_MS) {
      stats.deferred += 1;
      continue;
    }
    if (settings.paused) {
      if (await claimSlotRun(client.id, slot.slotAt, { outcome: "paused", platform })) stats.paused += 1;
      continue;
    }
    if (slot.action === "skip") {
      const claimed = await claimSlotRun(client.id, slot.slotAt, {
        outcome: "skipped",
        detail: "Slot penceresi kaçırıldı (1 saatten geç görüldü)",
        platform,
      });
      if (claimed) stats.skipped += 1;
      continue;
    }
    if (!(await claimSlotRun(client.id, slot.slotAt, { platform }))) {
      stats.lost += 1;
      continue;
    }

    if (platform === "tiktok") {
      // TikTok 24 saatte en fazla 5 bekleyen taslak kabul ediyor; altıncıyı
      // denemek 403 alıp slotu yine boş geçirirdi — burada sormak ucuz.
      const since = new Date(slot.slotAt.getTime() - 24 * 60 * 60 * 1000);
      if ((await countClientPlatformUploads(client.id, "tiktok", since, slot.slotAt)) >= TIKTOK_PENDING_SHARE_LIMIT) {
        await finishSlotRun(
          client.id,
          slot.slotAt,
          { outcome: "empty", detail: "TikTok'un 24 saatlik 5 taslak sınırı doldu — video harcanmadı" },
          "video",
          platform
        );
        stats.empty += 1;
        continue;
      }
    }

    if (platform === "youtube") {
      const window = youtubeQuotaWindow(now);
      if ((await countPlatformUploads("youtube", window.from, window.to)) >= youtubeDailyLimit()) {
        await finishSlotRun(
          client.id,
          slot.slotAt,
          { outcome: "empty", detail: "YouTube günlük sınırı doldu — video harcanmadı" },
          "video",
          platform
        );
        stats.empty += 1;
        continue;
      }
    }

    // Instagram yayın yapabiliyorsa yeni video önce ona (bkz. platform-pick.ts).
    const instagramActive =
      !settings.paused &&
      isPublishTarget(client) &&
      !isInstagramTokenExpired(client.instagramTokenExpiry);

    const picked = await withClientPickLock(client.id, async (tx) => {
      const exclude = new Set<string>();
      for (let attempt = 0; attempt < PICK_ATTEMPTS; attempt += 1) {
        const candidates = (await loadPickCandidates(client.id, tx)).filter((p) => !exclude.has(p.id));
        const result = pickForPlatform(platform, candidates, {
          slotAt: slot.slotAt,
          timezone: settings.timezone,
          instagramActive,
        });
        if (!result) return null;
        const publicationId = await claimPublication(tx, {
          postId: result.post.id,
          clientId: client.id,
          platform,
          slotAt: slot.slotAt,
          maxAttempts: MAX_PUBLICATION_ATTEMPTS,
        });
        if (publicationId) return { postId: result.post.id, publicationId };
        exclude.add(result.post.id);
      }
      return null;
    });

    if (!picked) {
      await finishSlotRun(
        client.id,
        slot.slotAt,
        { outcome: "empty", detail: "Uygun video yok" },
        "video",
        platform
      );
      stats.empty += 1;
      continue;
    }
    await attachPostToSlotRun(client.id, slot.slotAt, picked.postId, "video", platform);
    // Atılamazsa satır `claimed` kalır; süpürücü 2 dk sonra yeniden atar.
    await enqueuePlatformUpload(picked.publicationId);
    stats.platformQueued += 1;
  }
}

/**
 * V12 — reklam saati (K36). Vadesi gelmemiş, penceresi kaçmış ya da
 * yapılacak işi olmayan reklam saati için SATIR YAZILMAZ: reklam ek paylaşım,
 * "bu saatte reklam çıkmadı" bir hata değil, sıradan gün. Satır yalnızca
 * gerçekten yayın denendiğinde doğar (idempotency kilidi olarak).
 */
async function processAdSlot(
  settings: QueueClient,
  now: Date,
  stats: Stats,
  touched: Set<string>,
  elapsed: () => number
): Promise<void> {
  if (!settings.adsEnabled || settings.paused) return;
  const { client } = settings;

  const since = new Date(now.getTime() - 2 * SLOT_WINDOW_MS);
  const due = dueAdSlots(settings, now, await recentSlotRunTimes(client.id, since, "ad"));
  if (due.length === 0) return;
  // Tek reklam saati + 1 saatlik pencere: listede en fazla bir an olur.
  const slotAt = due[due.length - 1];

  // Sayaç hiç kurulmamışsa (açılışta yazılamadı ya da elle bozuldu) bu tur
  // onu kurmakla geçer. Geçmişin tamamını saymak ilk reklam saatinde, müşteri
  // daha ayarı yeni açmışken reklam çıkarırdı.
  if (!settings.adCountFrom) {
    await advanceAdCounter({
      clientId: client.id,
      expectedFrom: null,
      now,
      nextAfter: rollGap(settings.adMinGap, settings.adMaxGap),
    });
    return;
  }
  const published = await countPublishedVideosSince(client.id, settings.adCountFrom);
  if (videosUntilAd(published, settings) > 0) return;

  // Instagram tarafı hazır değilse reklam HARCANMAZ ve satır yazılmaz; bunun
  // bildirimini video slotu zaten atıyor (bir sorun, iki e-posta olmasın).
  if (!isPublishTarget(client) || isInstagramTokenExpired(client.instagramTokenExpiry)) return;

  if (elapsed() > START_DEADLINE_MS) {
    // Takip uyandırması (60 sn) hâlâ pencerenin içinde; satır yazılmadığı için onu yeniden görür.
    stats.deferred += 1;
    return;
  }

  const pool = await loadAdPool(client.id);
  if (!pickNextAd(pool)) return;
  if (!(await claimSlotRun(client.id, slotAt, { kind: "ad" }))) {
    stats.lost += 1;
    return;
  }

  // Aynı reklamı başka bir reklam saati (ayar değişikliği günü, eşzamanlı
  // tick) kapmış olabilir; kaybeden sıradakine geçer.
  const exclude = new Set<string>();
  for (let attempt = 0; attempt < PICK_ATTEMPTS; attempt += 1) {
    const next = pickNextAd(pool.filter((ad) => !exclude.has(ad.id)));
    if (!next) break;
    if (!(await claimAdForSlot({ clientId: client.id, postId: next.id, slotAt }))) {
      exclude.add(next.id);
      continue;
    }
    await attachPostToSlotRun(client.id, slotAt, next.id, "ad");

    if (!(await prepareAdForPublish(client.id, next.id, settings.adCaption))) {
      await releaseAdClaim(client.id, next.id, slotAt);
      stats.adFailed += 1;
      await finishSlotRun(
        client.id,
        slotAt,
        { outcome: "failed", detail: "Reklam yayına hazırlanamadı (metin yok ya da durumu değişti)" },
        "ad"
      );
      return;
    }

    touched.add(next.id);
    const outcome = await publishApprovedPost(next.id);
    if (outcome.publishStatus !== "published") {
      if (outcome.tokenRevoked) markRevokedInMemory(settings, now);
      // Sonuç e-postası/push'u ve SlotRun'ın kapanışı `publish-post`un
      // kancasında; buradaki yazım kanca patladıysa diye (koşullu, ezmez).
      // Sayaç İLERLEMEZ: reklam çıkmadı, sıradaki reklam saati yeniden dener.
      stats.adFailed += 1;
      await finishSlotRun(
        client.id,
        slotAt,
        { outcome: "failed", detail: outcome.publishError ?? `Yayın durumu: ${outcome.publishStatus}` },
        "ad"
      );
      return;
    }

    stats.adPublished += 1;
    await finishSlotRun(client.id, slotAt, { outcome: "published" }, "ad");
    await advanceAdCounter({
      clientId: client.id,
      expectedFrom: settings.adCountFrom,
      now: new Date(),
      nextAfter: rollGap(settings.adMinGap, settings.adMaxGap),
    });
    // Son reklam buydu: tek seferlik bildirim. Tetik bu geçiş olduğu için
    // ayrı bir "gönderildi" bayrağı gerekmiyor — boş havuzda bir daha
    // yayın olmaz, bu dal bir daha koşmaz.
    if (!pickNextAd(await loadAdPool(client.id))) {
      await notifyAdPoolEmpty(settings);
    }
    return;
  }

  // Her adayı başka bir reklam saati kaptı.
  await finishSlotRun(
    client.id,
    slotAt,
    { outcome: "empty", detail: "Uygun reklam başka bir saate gitti" },
    "ad"
  );
}

/** "Reklam havuzu boşaldı" e-postası + push — akışı asla düşürmez. */
async function notifyAdPoolEmpty(settings: QueueClient): Promise<void> {
  try {
    const result = await sendAdPoolEmptyEmail({
      to: queueRecipient(settings, settings.client.email),
      clientName: settings.client.name,
      portalUrl: portalUrl(),
    });
    if (!result.sent) {
      console.error(`[queue:tick] havuz boş e-postası gitmedi: ${settings.clientId} (${result.reason})`);
    }
  } catch (error) {
    console.error("[queue:tick] havuz boş e-postası patladı:", error);
  }
  await notifyClientUsers(settings.clientId, adPoolEmptyPush());
}

/**
 * Yayın 190 aldı: DB'de token "süresi dolmuş" işaretlendi, ama bu turun elindeki
 * müşteri kaydı işaretten ÖNCE okundu. Aynı turda vadesi gelen ikinci slot ya da
 * reklam saati kapıdan geçip bir video/reklam daha yakmasın diye kayıt burada
 * da güncellenir. Sonraki tick zaten DB'den taze okur.
 */
function markRevokedInMemory(settings: QueueClient, now: Date): void {
  settings.client.instagramTokenExpiry = now;
}

/** Sahiplenilmiş TEK bir slotu sonuçlandırır. */
async function runSlot(
  settings: QueueClient,
  slotAt: Date,
  now: Date,
  stats: Stats,
  touched: Set<string>
): Promise<void> {
  const { client } = settings;
  const to = queueRecipient(settings, client.email);

  // Instagram tarafı hazır değilse video HARCANMAZ. `publishApprovedPost` bu
  // durumda postu `skipped`/`failed` yapardı ve her slot kuyruktan bir video
  // daha yakardı; bağlantı düzeldiğinde kuyruk kaldığı yerden sürmeli.
  const blocked = !isPublishTarget(client)
    ? "Instagram hesabı bağlı değil"
    : isInstagramTokenExpired(client.instagramTokenExpiry)
      ? // 190 (Meta iptal etti) da buraya düşer: `instagram-revoked.ts` bitiş
        // tarihini "şimdi"ye çekiyor. İkisinin çaresi aynı, metin ikisini de söyler.
        "Instagram erişim izni geçersiz ya da süresi dolmuş — panelden yeniden bağlanmalı"
      : null;
  if (blocked) {
    await finishSlotRun(client.id, slotAt, { outcome: "failed", detail: blocked });
    stats.failed += 1;
    await notifySlotEmpty(settings, to, slotAt, "blocked", { detail: blocked });
    // Bunu yalnızca ajans düzeltebilir (hesabı bağlamak / token yenilemek).
    await notifyAgencyTeam(client.agencyId, {
      agencyEmail: client.agency.email,
      event: "queue_failed",
      clientName: client.name,
      postRef: "Kuyruk",
      publishError: `${blocked} — kuyruk bekliyor, video harcanmadı`,
    }).catch((error) => console.error("[queue:tick] ajans bildirimi hatası:", error));
    return;
  }

  const exclude = new Set<string>();
  for (let attempt = 0; attempt < PICK_ATTEMPTS; attempt += 1) {
    // V13: seçim + sahiplenme müşteri kilidi altında — aynı ana düşen
    // YouTube/TikTok seçimi "bugün Instagram'a gitti mi"yi yarım görmesin.
    // Kural `pickNext`le aynı (taze, kuyruk sırası); ek olarak başka
    // platformda çıkmış ama Instagram'a hiç gitmemiş video tekrar adayı.
    const pick = await withClientPickLock(client.id, async (tx) => {
      const candidates = (await loadPickCandidates(client.id, tx)).filter(
        (post) => !exclude.has(post.id)
      );
      const result = pickForPlatform("instagram", candidates, {
        slotAt,
        timezone: settings.timezone,
        instagramActive: true,
      });
      if (!result) return null;
      // İki FARKLI slot aynı postu seçmiş olabilir; kaybeden sıradakine geçer.
      const claimed = await claimPostForSlot(
        { clientId: client.id, postId: result.post.id, slotAt, now },
        tx
      );
      return { post: result.post, claimed };
    });

    if (!pick) {
      await finishSlotRun(client.id, slotAt, { outcome: "empty", detail: "Kuyruk boş" });
      stats.empty += 1;
      await notifySlotEmpty(settings, to, slotAt, "empty", {});
      return;
    }
    const next = pick.post;
    if (!pick.claimed) {
      exclude.add(next.id);
      continue;
    }
    await attachPostToSlotRun(client.id, slotAt, next.id);

    // K33: portalda müşteri onayı yok; kararı kuyruk verir ve bu, kimin
    // verdiği bilinsin diye audit'e yazılır. Yayın kilidi `status: approved`
    // şartını taşıdığı için bu adım atlanamaz. Koşullu (`pending`): onaylı
    // (K33 öncesinden kalan) videoya ikinci satır yazılmaz.
    if (next.status === "pending") {
      await autoApprovePost(client.id, next.id);
    }

    touched.add(next.id);
    const outcome = await publishApprovedPost(next.id);

    if (outcome.publishStatus === "published") {
      stats.published += 1;
      await finishSlotRun(client.id, slotAt, { outcome: "published" });
    } else if (outcome.publishStatus === "publishing") {
      // Instagram videoyu hâlâ işliyor: sonuç satırı BOŞ kalır, yayını takip
      // uyandırması `resumePublish` ile bitirir ve sonucu `publish-post`un kancası yazar.
      stats.publishing += 1;
    } else {
      stats.failed += 1;
      await finishSlotRun(client.id, slotAt, {
        outcome: "failed",
        detail: outcome.publishError ?? `Yayın durumu: ${outcome.publishStatus}`,
      });
      if (outcome.tokenRevoked) markRevokedInMemory(settings, now);
    }
    return;
  }

  // Her seçimi başka bir slot kaptı — bu slot için video kalmadı sayılır.
  await finishSlotRun(client.id, slotAt, { outcome: "empty", detail: "Uygun video başka slota gitti" });
  stats.empty += 1;
}

/** "Slot boş kaldı" e-postası + telefon bildirimi (V7c) — akışı asla düşürmez. */
async function notifySlotEmpty(
  settings: QueueClient,
  to: string,
  slotAt: Date,
  reason: SlotEmptyReason,
  extra: { detail?: string }
): Promise<void> {
  try {
    const result = await sendSlotEmptyEmail({
      to,
      clientName: settings.client.name,
      slotAt,
      timezone: settings.timezone,
      reason,
      detail: extra.detail ?? null,
      portalUrl: portalUrl(),
    });
    if (!result.sent) {
      console.error(`[queue:tick] slot e-postası gitmedi: ${settings.clientId} (${result.reason})`);
    }
  } catch (error) {
    console.error("[queue:tick] slot e-postası patladı:", error);
  }
  // E-postanın try'ının DIŞINDA: e-posta patlasa da bildirim gitsin.
  // `notifyClientUsers` throw etmez.
  await notifyClientUsers(
    settings.clientId,
    slotEmptyPush({
      slotAt,
      timezone: settings.timezone,
      reason,
    })
  );
}
