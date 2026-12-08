import { createHash, randomBytes } from "node:crypto";
import type { Platform } from "@prisma/client";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret, tryDecryptSecret } from "@/lib/crypto";
import { notifyAgencyTeam } from "@/lib/agency-notify";
import { notifyClientUsers } from "@/lib/push";
import { channelRevokedPush } from "@/lib/push-messages";
import { appUrl } from "@/lib/qstash";
import {
  authorizationUrl,
  createPkce,
  exchangeCode,
  fetchChannel,
  revokeToken,
  youtubeConfigured,
} from "@/lib/youtube";
import {
  TikTokError,
  exchangeTiktokCode,
  fetchTiktokUser,
  refreshTiktokTokens,
  revokeTiktokToken,
  tiktokAuthorizationUrl,
  tiktokConfigured,
} from "@/lib/tiktok";

/**
 * V13b (K37) — müşterinin YouTube/TikTok hesabını portaldan bağlaması.
 *
 * Neden bu dosya `getClientScopedDb`in dışında: OAuth dönüşü (`callback`)
 * oturumsuz gelebiliyor — iOS'ta ana ekrandan açılan portal sağlayıcıya
 * giderken ayrı bir tarayıcı sayfası açıyor ve dönüş o sayfanın çerez
 * kavanozuna düşüyor. Müşteri bu yüzden oturumdan değil, bağlamayı oturumla
 * başlatırken yazılan TEK KULLANIMLIK `OAuthState` satırından okunur. Ham
 * `state` DB'de durmaz (hash'i), 10 dakikada geçersizleşir, tüketimi koşullu
 * silmedir: yarışta tek kazanan. Oturum çerezi dönüşte VARSA ve başka bir
 * müşteriyi gösteriyorsa bağlama reddedilir (route).
 */

export type ChannelPlatform = Extract<Platform, "youtube" | "tiktok">;

export const PLATFORM_LABEL: Record<ChannelPlatform, string> = {
  youtube: "YouTube",
  tiktok: "TikTok",
};

const STATE_TTL_MS = 10 * 60 * 1000;

/** URL parçasından desteklenen platform; desteklenmiyorsa null. */
export function connectablePlatform(value: string): ChannelPlatform | null {
  return value === "youtube" || value === "tiktok" ? value : null;
}

export function platformConfigured(platform: ChannelPlatform): boolean {
  return platform === "youtube" ? youtubeConfigured() : tiktokConfigured();
}

export function redirectUri(platform: ChannelPlatform): string | null {
  const base = appUrl();
  return base ? `${base}/api/channels/${platform}/callback` : null;
}

function hashState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

/**
 * Bağlamayı başlatır: `state` + PKCE üretir, sağlayıcının onay adresini
 * döner. Süresi geçmiş eski state satırları da burada budanır — ayrı bir
 * temizlik işi Neon'u bir kez daha uyandırmaya değmez.
 */
export async function startConnect(
  clientId: string,
  platform: ChannelPlatform,
  now: Date = new Date()
): Promise<string> {
  const callback = redirectUri(platform);
  if (!callback) throw new Error("APP_URL tanımlı değil");
  const state = randomBytes(32).toString("base64url");
  // TikTok'un web Login Kit'i PKCE kullanmıyor; verifier yine üretilip
  // saklanıyor (kolon zorunlu) ama TikTok'a gitmiyor — koruma `state`te.
  const { verifier, challenge } = createPkce();
  await db.oAuthState.deleteMany({ where: { expiresAt: { lt: now } } });
  await db.oAuthState.create({
    data: {
      stateHash: hashState(state),
      clientId,
      platform,
      codeVerifier: encryptSecret(verifier),
      expiresAt: new Date(now.getTime() + STATE_TTL_MS),
    },
  });
  return platform === "youtube"
    ? authorizationUrl({ state, challenge, redirectUri: callback })
    : tiktokAuthorizationUrl({ state, redirectUri: callback });
}

/** `state`i tüketir; geçersiz, süresi geçmiş ya da zaten kullanılmışsa null. */
export async function consumeState(
  state: string,
  platform: ChannelPlatform,
  now: Date = new Date()
): Promise<{ clientId: string; verifier: string } | null> {
  const stateHash = hashState(state);
  const row = await db.oAuthState.findUnique({ where: { stateHash } });
  if (!row || row.platform !== platform) return null;
  // Karar silmenin koşulunda: iki eşzamanlı dönüşten yalnızca biri sayacı 1 görür.
  const consumed = await db.oAuthState.deleteMany({
    where: { stateHash, platform, expiresAt: { gt: now } },
  });
  if (consumed.count !== 1) return null;
  return { clientId: row.clientId, verifier: decryptSecret(row.codeVerifier) };
}

/** Kodu token'a çevirir, kanalı okur, bağlantıyı yazar. Hata sınıfı `YouTubeError`. */
export async function completeYoutubeConnect(input: {
  clientId: string;
  code: string;
  verifier: string;
}): Promise<{ displayName: string }> {
  const callback = redirectUri("youtube");
  if (!callback) throw new Error("APP_URL tanımlı değil");
  const tokens = await exchangeCode({ code: input.code, verifier: input.verifier, redirectUri: callback });
  const channel = await fetchChannel(tokens.accessToken);
  const displayName = channel?.title ?? "YouTube kanalı";
  const data = {
    refreshToken: encryptSecret(tokens.refreshToken),
    externalAccountId: channel?.id ?? null,
    displayName,
    status: "connected" as const,
    connectedAt: new Date(),
    revokedAt: null,
  };
  await db.clientChannel.upsert({
    where: { clientId_platform: { clientId: input.clientId, platform: "youtube" } },
    create: { clientId: input.clientId, platform: "youtube", ...data },
    update: data,
  });
  return { displayName };
}

/**
 * V13d — TikTok dönüşü. Kapsamlar TikTok'ta tek tek kapatılabiliyor: müşteri
 * `video.upload`u kapatıp onaylarsa bağlantı işe yaramaz, kaydedilmez
 * (`TikTokError("permanent")` → route "izin eksik" der).
 */
export async function completeTiktokConnect(input: {
  clientId: string;
  code: string;
}): Promise<{ displayName: string }> {
  const callback = redirectUri("tiktok");
  if (!callback) throw new Error("APP_URL tanımlı değil");
  const tokens = await exchangeTiktokCode({ code: input.code, redirectUri: callback });
  if (!tokens.scopes.includes("video.upload")) {
    await revokeTiktokToken(tokens.accessToken);
    throw new TikTokError("permanent", "TikTok bağlama: video.upload izni verilmedi");
  }
  // Görünen ad yalnız portaldaki "Bağlı · ad" için; okunamazsa bağlama düşmez.
  const user = await fetchTiktokUser(tokens.accessToken).catch(() => ({ openId: null, displayName: null }));
  const displayName = user.displayName ?? "TikTok hesabı";
  const data = {
    refreshToken: encryptSecret(tokens.refreshToken),
    externalAccountId: tokens.openId ?? user.openId,
    displayName,
    status: "connected" as const,
    connectedAt: new Date(),
    revokedAt: null,
  };
  await db.clientChannel.upsert({
    where: { clientId_platform: { clientId: input.clientId, platform: "tiktok" } },
    create: { clientId: input.clientId, platform: "tiktok", ...data },
    update: data,
  });
  return { displayName };
}

export type TiktokAccess =
  | { ok: true; accessToken: string }
  | { ok: false; reason: "not_connected" | "revoked" };

/**
 * V13d — TikTok erişim token'ı. TikTok refresh token'ı HER yenilemede
 * değiştiriyor ve eskisini öldürüyor: aynı müşteri için iki eşzamanlı
 * yenilemeden ikincisi `invalid_grant` alıp sağlam kanalı "kopuk" sayardı.
 * Bu yüzden oku → yenile → yaz müşteri başına danışma kilidinin içinde
 * (kilit anahtarı video seçim kilidinden ayrı: biri ötekini beklemesin).
 *
 * Yenileme TikTok'ta başarılı olup yeni token DB'ye yazılamazsa kanal bir
 * sonraki yenilemede ölür (eskisi geçersiz). Yazma bu yüzden bir kez de
 * işlemin DIŞINDA, taze bağlantıyla denenir.
 *
 * `auth` hatası kanalı kopuk işaretler (bildirim bir kez); başka hatalar
 * çağırana gider (geçici sayılır).
 */
export async function tiktokAccessToken(
  clientId: string,
  opts: { markRevoked?: boolean } = {}
): Promise<TiktokAccess> {
  // Kutu: işlemin içinde atanıp `catch`te okunuyor (TS geri çağrıdaki atamayı izlemez).
  const pending: { rotated: { refreshToken: string } | null } = { rotated: null };
  try {
    const result = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tiktok-token:${clientId}`}))`;
        const channel = await tx.clientChannel.findUnique({
          where: { clientId_platform: { clientId, platform: "tiktok" } },
          select: { status: true, refreshToken: true },
        });
        const current =
          channel?.status === "connected" && channel.refreshToken ? tryDecryptSecret(channel.refreshToken) : null;
        if (!current) return { ok: false as const, reason: "not_connected" as const };
        const tokens = await refreshTiktokTokens(current);
        pending.rotated = { refreshToken: encryptSecret(tokens.refreshToken) };
        await tx.clientChannel.updateMany({
          where: { clientId, platform: "tiktok", status: "connected" },
          data: pending.rotated,
        });
        pending.rotated = null;
        return { ok: true as const, accessToken: tokens.accessToken };
      },
      // Kilit beklemesi + TikTok'a bir HTTP isteği; Prisma'nın 5 sn'si dar.
      { timeout: 20_000, maxWait: 10_000 }
    );
    return result;
  } catch (error) {
    if (pending.rotated) await saveRotatedToken(clientId, pending.rotated);
    if (error instanceof TikTokError && error.kind === "auth") {
      if (opts.markRevoked !== false) await markChannelRevoked(clientId, "tiktok");
      return { ok: false, reason: "revoked" };
    }
    throw error;
  }
}

async function saveRotatedToken(clientId: string, data: { refreshToken: string }): Promise<void> {
  try {
    await db.clientChannel.updateMany({ where: { clientId, platform: "tiktok", status: "connected" }, data });
  } catch (error) {
    // Kanal bir sonraki yenilemede kopacak; müşteri yeniden bağlamalı.
    console.error("[channels] TikTok yeni refresh token yazılamadı:", (error as Error).name);
  }
}

/**
 * Müşteri bağlantıyı kendisi keser. Token silinir, Google tarafındaki izin
 * de düşürülmeye çalışılır (başarısızlığı akışı durdurmaz). Yolda olan
 * yükleme bir sonraki adımında "bağlı değil" görür ve videoyu havuza bırakır.
 */
export async function disconnectChannel(clientId: string, platform: ChannelPlatform): Promise<boolean> {
  const channel = await db.clientChannel.findUnique({
    where: { clientId_platform: { clientId, platform } },
    select: { refreshToken: true },
  });
  if (!channel) return false;
  // TikTok'un iptal ucu refresh değil ACCESS token istiyor: kesmeden önce bir
  // tane alınır (kilitli yol). Alınamazsa yerel kesme yine yapılır.
  const tiktokAccess =
    platform === "tiktok"
      ? await tiktokAccessToken(clientId, { markRevoked: false }).catch(() => null)
      : null;
  await db.clientChannel.updateMany({
    where: { clientId, platform },
    data: { status: "revoked", refreshToken: null, revokedAt: new Date() },
  });
  const token = channel.refreshToken ? tryDecryptSecret(channel.refreshToken) : null;
  if (token && platform === "youtube") await revokeToken(token);
  if (tiktokAccess?.ok) await revokeTiktokToken(tiktokAccess.accessToken);
  return true;
}

/**
 * Sağlayıcı izni geri aldı (`invalid_grant`). Koşullu geçiş: aynı anda iki
 * yükleme aynı hatayı görürse yalnızca biri bildirim gönderir — slot başına
 * e-posta yağmuru olmasın. Throw etmez.
 */
export async function markChannelRevoked(clientId: string, platform: ChannelPlatform): Promise<boolean> {
  try {
    const result = await db.clientChannel.updateMany({
      where: { clientId, platform, status: "connected" },
      data: { status: "revoked", refreshToken: null, revokedAt: new Date() },
    });
    if (result.count !== 1) return false;
    const client = await db.client.findUnique({
      where: { id: clientId },
      select: { name: true, agencyId: true, agency: { select: { email: true } } },
    });
    const label = PLATFORM_LABEL[platform];
    if (client) {
      await notifyAgencyTeam(client.agencyId, {
        agencyEmail: client.agency.email,
        event: "platform_notice",
        clientName: client.name,
        postRef: `${label} bağlantısı`,
        publishError: `${label} bağlantısı koptu (izin geri alınmış ya da süresi dolmuş). Videolar harcanmadı; müşteri portaldan yeniden bağlayınca sürer.`,
      }).catch((error) => console.error("[channels] ajans bildirimi hatası:", error));
    }
    await notifyClientUsers(clientId, channelRevokedPush(label));
    return true;
  } catch (error) {
    console.error("[channels] kanal kopuk işaretlenemedi:", (error as Error).message);
    return false;
  }
}

/** Bağlanınca ajansa görünürlük: yanlış hesaba bağlanmayı (OAuth CSRF dahil) fark ettirir. */
export async function notifyConnected(clientId: string, platform: ChannelPlatform, displayName: string) {
  const client = await db.client.findUnique({
    where: { id: clientId },
    select: { name: true, agencyId: true, agency: { select: { email: true } } },
  });
  if (!client) return;
  await notifyAgencyTeam(client.agencyId, {
    agencyEmail: client.agency.email,
    event: "platform_notice",
    clientName: client.name,
    postRef: `${PLATFORM_LABEL[platform]} bağlandı`,
    publishError: `${PLATFORM_LABEL[platform]} hesabı bağlandı: "${displayName}". Bu hesap senin bildiğin hesap değilse portaldan bağlantıyı kestir.`,
  }).catch((error) => console.error("[channels] ajans bildirimi hatası:", error));
}
