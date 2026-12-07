import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Video kuyruğu (V1) — portal videoları ve kareleri için Cloudflare R2.
 *
 * Bucket GİZLİ; public erişim ve `r2.dev` adresi yok. Her erişim süreli imzalı
 * URL'le (K5): portal oynatıcısı, fal Whisper, Claude'a giden kareler ve
 * Instagram konteyneri aynı mekanizmayı kullanıyor. İmzalı URL YALNIZCA kapsam
 * doğrulandıktan sonra üretilmeli — anahtar düzeni bunu kolaylaştırmak için
 * `clients/<clientId>/...` önekli (bkz. `keyBelongsToClient`).
 *
 * Mevcut ajans/furi akışı Vercel Blob'da kalıyor (`blob.ts`); bu dosya ona
 * dokunmuyor.
 */

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("Video depolama (R2) yapılandırılmamış");
  }
}

type R2Config = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
};

function readConfig(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

/**
 * Env boşken sistem çalışmaya devam eder ama sessizce değil (CLAUDE.md deseni):
 * portal yüklemesi açık bir hatayla kapanır, çekirdek onay akışı etkilenmez.
 */
export function r2Configured(): boolean {
  return readConfig() !== null;
}

let cached: { client: S3Client; bucket: string } | null = null;

function r2(): { client: S3Client; bucket: string } {
  if (cached) return cached;
  const config = readConfig();
  if (!config) throw new StorageNotConfiguredError();
  cached = {
    bucket: config.bucket,
    client: new S3Client({
      // R2 S3 uyumlu; bölge kavramı yok, SDK yine de bir değer istiyor.
      region: "auto",
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    }),
  };
  return cached;
}

/** Testlerin env değiştirdikten sonra istemciyi sıfırlayabilmesi için. */
export function resetStorageClientForTests(): void {
  cached = null;
}

// ─── Anahtar düzeni ──────────────────────────────────────────────────────

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function assertId(value: string, name: string): void {
  // Kimlikler cuid; `/` ya da `..` taşıyan bir değer başka müşterinin önekine
  // kaçabilirdi. Kaynağı her zaman DB olsa da anahtar üretimi ucuz bir yerde
  // ikinci kez korunuyor.
  if (!SAFE_ID.test(value)) throw new Error(`Geçersiz ${name}`);
}

export function videoKey(clientId: string, postId: string, ext: string): string {
  assertId(clientId, "clientId");
  assertId(postId, "postId");
  if (!/^[a-z0-9]{2,5}$/.test(ext)) throw new Error("Geçersiz uzantı");
  return `clients/${clientId}/videos/${postId}.${ext}`;
}

export function frameKey(clientId: string, postId: string, index: number): string {
  assertId(clientId, "clientId");
  assertId(postId, "postId");
  if (!Number.isInteger(index) || index < 0 || index > 99) throw new Error("Geçersiz kare");
  return `clients/${clientId}/frames/${postId}/${index}.jpg`;
}

/** V12 — reklam görseli. Instagram `image_url` yalnızca JPEG kabul ediyor: uzantı sabit. */
export function adImageKey(clientId: string, postId: string): string {
  assertId(clientId, "clientId");
  assertId(postId, "postId");
  return `clients/${clientId}/ads/${postId}.jpg`;
}

/** Müşterinin bütün nesnelerinin öneki; depolama göstergesi bunu toplar. */
/** Tüm müşterilerin nesneleri bunun altında — bucket geneli depolama tavanı buna bakar. */
export const ALL_CLIENTS_PREFIX = "clients/";

export function clientStoragePrefix(clientId: string): string {
  assertId(clientId, "clientId");
  return `${ALL_CLIENTS_PREFIX}${clientId}/`;
}

/** İmzalı URL üretmeden önceki son kapı: anahtar bu müşterinin önekinde mi? */
export function keyBelongsToClient(key: string, clientId: string): boolean {
  return key.startsWith(`clients/${clientId}/`) && !key.includes("..");
}

// ─── İmzalı URL'ler ──────────────────────────────────────────────────────

/** Yükleme: tarayıcı doğrudan R2'ye PUT eder (Vercel'in 4.5 MB gövde sınırı yok). */
export const PUT_URL_TTL_SECONDS = 15 * 60;
/** Portal oynatıcı ve Claude kareleri için. */
export const GET_URL_TTL_SECONDS = 60 * 60;
/**
 * Instagram konteyneri ve fal için üst sınır. SigV4 imzası en fazla 7 gün
 * geçerli; Instagram videoyu konteyner kurulurken bir kez indiriyor.
 */
export const MAX_GET_URL_TTL_SECONDS = 7 * 24 * 60 * 60;

export async function signPutUrl(
  key: string,
  contentType: string,
  ttlSeconds: number = PUT_URL_TTL_SECONDS
): Promise<string> {
  const { client, bucket } = r2();
  // ContentType imzaya giriyor: tarayıcı başka bir tip beyan ederse R2 reddeder.
  return getSignedUrl(
    client,
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
    { expiresIn: ttlSeconds }
  );
}

export async function signGetUrl(
  key: string,
  ttlSeconds: number = GET_URL_TTL_SECONDS
): Promise<string> {
  const { client, bucket } = r2();
  return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn: Math.min(ttlSeconds, MAX_GET_URL_TTL_SECONDS),
  });
}

/**
 * Portalda GÖSTERİLEN kapak/video için imza penceresi. İmza zamanı pencerenin
 * başına sabitlenir: aynı pencere içinde üretilen her adres BİREBİR aynı olur
 * ve tarayıcı önbelleği çalışır. Eskiden imza saniyelik değiştiği için (analizde
 * aynı sayfa 2 sn arayla çekildi, 5 kapağın 5'i farklı adres) kuyruk her
 * açılışta bütün kapakları mobil veriyle yeniden indiriyordu.
 */
export const DISPLAY_URL_WINDOW_SECONDS = 60 * 60;

/**
 * Gösterim adresi: pencere başında imzalanır, İKİ pencere geçerlidir — üretildiği
 * andan itibaren en az bir pencere (1 saat) çalışır. Yanıt `Cache-Control`
 * taşır (R2 `response-cache-control`'ü uyguluyor; 2026-09-28'de denendi) —
 * nesneler tarayıcıdan tipsiz başlıkla yüklendiği için kendi başlıkları yok.
 * `private`: adres imzalı ve müşteriye özel, paylaşılan önbelleklere girmesin.
 */
export async function signDisplayUrl(key: string, now: Date = new Date()): Promise<string> {
  const { client, bucket } = r2();
  const windowMs = DISPLAY_URL_WINDOW_SECONDS * 1000;
  const signingDate = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseCacheControl: `private, max-age=${DISPLAY_URL_WINDOW_SECONDS}`,
    }),
    { expiresIn: DISPLAY_URL_WINDOW_SECONDS * 2, signingDate }
  );
}

export type ObjectInfo = { size: number; contentType: string | null };

/**
 * Yüklemenin gerçekten tamamlandığının kanıtı. İstemcinin "yükledim" demesine
 * güvenilmez: dosya yoksa ya da boyutu sınırı aşıyorsa post kuyruğa girmez.
 */
export async function headObject(key: string): Promise<ObjectInfo | null> {
  const { client, bucket } = r2();
  try {
    const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { size: out.ContentLength ?? 0, contentType: out.ContentType ?? null };
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode;
    if (status === 404) return null;
    throw error;
  }
}

/**
 * Küçük bir nesnenin (kare) baytları; yoksa `null`. Caption'da kareler
 * Claude'a adres değil İÇERİK olarak gidiyor: imzalı adresi Claude'un kendisinin
 * indirmesi zaman zaman geçici bir 400'le düşüyordu (2026-09-28 analizi) ve
 * hata kalıcı sayılıp caption "üretilemedi"de kalıyordu. Büyük nesneler
 * (video) için KULLANMA — tamamı belleğe alınıyor.
 */
export async function getObjectBytes(key: string): Promise<Uint8Array | null> {
  const { client, bucket } = r2();
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!out.Body) return null;
    return await out.Body.transformToByteArray();
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode;
    if (status === 404) return null;
    throw error;
  }
}

/**
 * V13b — büyük nesnenin bir dilimi (`start`–`end` dahil). YouTube'a yükleme
 * videoyu parça parça okuyup gönderiyor: bellek bir parçayla (8 MiB) sınırlı
 * kalsın, tamamı (`getObjectBytes`) fonksiyona hiç alınmasın.
 */
export async function getObjectRange(key: string, start: number, end: number): Promise<Uint8Array> {
  const { client, bucket } = r2();
  const out = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${start}-${end}` })
  );
  if (!out.Body) throw new Error("R2 dilimi boş döndü");
  return out.Body.transformToByteArray();
}

/**
 * V13 — nesneyi diske indirir (YouTube'a gitmeden önce dikey çevirme,
 * `video-vertical.ts`). Akışla: 300 MB'lık video belleğe alınmaz.
 */
export async function downloadObjectToFile(key: string, path: string): Promise<void> {
  const { client, bucket } = r2();
  const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!out.Body) throw new Error("R2 nesnesi boş döndü");
  const { createWriteStream } = await import("node:fs");
  const { pipeline } = await import("node:stream/promises");
  await pipeline(out.Body as NodeJS.ReadableStream, createWriteStream(path));
}

/** V13 — diskteki dosyayı nesne olarak yazar (tek PUT; R2 sınırı 5 GB). */
export async function uploadFileAsObject(key: string, path: string, contentType: string): Promise<void> {
  const { client, bucket } = r2();
  const { createReadStream, statSync } = await import("node:fs");
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: createReadStream(path),
      ContentLength: statSync(path).size,
      ContentType: contentType,
    })
  );
}

/** Best-effort; silinemeyen nesne akışı düşürmez (post silme yolundaki Blob deseni). */
export async function deleteObject(key: string): Promise<boolean> {
  try {
    const { client, bucket } = r2();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error) {
    console.error(`[storage-r2] silinemedi: ${key}`, (error as Error).message);
    return false;
  }
}

// ─── Çok parçalı yükleme (V7b) ──────────────────────────────────────────

/**
 * iOS arka plana atılan sayfayı askıya alıyor; 150 MB'lık tek PUT yarıda
 * kalınca baştan başlıyordu. Çok parçalı yüklemede her parça ayrı bir imzalı
 * PUT: kopan parça tek başına yeniden denenir, bitmiş parçalar R2'de durur
 * (bkz. docs/video-kuyrugu/V7-pwa.md §5).
 *
 * `uploadId` yalnızca sunucuda (`Post.uploadId`) yaşar; bu fonksiyonlar onu
 * her zaman DB'den okunmuş hâliyle alır, istemcinin beyanıyla asla.
 */

/** Yeni çok parçalı yükleme açar ve R2'nin verdiği `uploadId`'yi döner. */
export async function createMultipartUpload(key: string, contentType: string): Promise<string> {
  const { client, bucket } = r2();
  // Nesnenin tipi burada, açılışta sabitleniyor (parça PUT'larında tip yok);
  // `complete`'teki `headObject` tip kontrolü bu değeri görür.
  const out = await client.send(
    new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType })
  );
  if (!out.UploadId) throw new Error("R2 çok parçalı yükleme kimliği dönmedi");
  return out.UploadId;
}

/** Tek bir parça için imzalı PUT URL'i. Parça numarası S3 kuralıyla 1..10000. */
export async function signUploadPartUrl(
  key: string,
  uploadId: string,
  partNumber: number,
  ttlSeconds: number = PUT_URL_TTL_SECONDS
): Promise<string> {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
    throw new Error("Geçersiz parça numarası");
  }
  const { client, bucket } = r2();
  return getSignedUrl(
    client,
    new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }),
    { expiresIn: ttlSeconds }
  );
}

export type CompletedPart = { partNumber: number; etag: string };

/**
 * Parçaları tek nesnede birleştirir. Hata FIRLATIR — çağıran taraf
 * `storageErrorCode` ile ayırır: `InvalidPart` / `InvalidPartOrder` /
 * `EntityTooSmall` istemcinin yanlış listesi (400), `NoSuchUpload` yüklemenin
 * artık olmadığı (ör. önceki bir `complete` birleştirmiş ya da iptal edilmiş).
 */
export async function completeMultipartUpload(
  key: string,
  uploadId: string,
  parts: CompletedPart[]
): Promise<void> {
  const { client, bucket } = r2();
  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        // S3 artan sıra ister; doğrulama zaten sıralıyor, burada yine de
        // garanti altına alınıyor ki çağıranın sırasına bağlı kalınmasın.
        Parts: [...parts]
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })),
      },
    })
  );
}

/**
 * Yarıda kalan yüklemenin parçalarını siler. Tamamlanmamış parçalar R2'de yer
 * kaplar ama nesne olarak listelenmez — iptal edilmezse görünmez bir çöp olur.
 * Yükleme zaten yoksa (`NoSuchUpload`) iş yapılmış sayılır; diğer hatalar
 * fırlatılır ki temizlik taslağı silip kimliği kaybetmesin.
 */
export async function abortMultipartUpload(key: string, uploadId: string): Promise<void> {
  const { client, bucket } = r2();
  try {
    await client.send(
      new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId })
    );
  } catch (error) {
    if (storageErrorCode(error) === "NoSuchUpload") return;
    throw error;
  }
}

/**
 * SDK hatasının S3 kodu (`NoSuchUpload`, `InvalidPart`…). SDK v3 modellenmiş
 * hatalarda kodu `name`e, modellenmemişlerde `Code`a koyuyor; ikisine de bakılır.
 */
export function storageErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const { Code, name } = error as { Code?: unknown; name?: unknown };
  if (typeof Code === "string") return Code;
  if (typeof name === "string") return name;
  return undefined;
}

// ─── Kullanım (portal depolama göstergesi) ──────────────────────────────

export type PrefixUsage = {
  /** Kotaya sayılan her şey: nesneler + yarım yüklemelerin parçaları. */
  totalBytes: number;
  videoBytes: number;
  videoCount: number;
  frameBytes: number;
};

/**
 * Önek altındaki kullanım, anlık. Boyutlar DB'de tutulmuyor (tutmak her silme
 * yolunda senkron gerektirirdi); V9 temizliği nesne sayısını ~100–200'de
 * tuttuğu için liste tek istekte bitiyor.
 *
 * Yarım çok parçalı yüklemenin parçaları `ListObjectsV2`'de görünmez ama yer
 * kaplar — süren büyük bir yükleme göstergede görünsün diye ayrıca toplanır.
 *
 * Cloudflare panelindeki "Bucket Size" ile karşılaştırma: o sayı gecikmeli ve
 * tepe değerde takılı kalabiliyor (29 Eyl: panel 2.14 GB, gerçek 1.4 GB —
 * Metrics grafiği doğruladı). Doğru olan bu liste.
 */
export async function prefixUsage(prefix: string): Promise<PrefixUsage> {
  const { client, bucket } = r2();
  const usage: PrefixUsage = { totalBytes: 0, videoBytes: 0, videoCount: 0, frameBytes: 0 };

  let token: string | undefined;
  do {
    const out = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token })
    );
    for (const object of out.Contents ?? []) {
      const size = object.Size ?? 0;
      usage.totalBytes += size;
      if (object.Key?.includes("/videos/")) {
        usage.videoBytes += size;
        usage.videoCount += 1;
      } else if (object.Key?.includes("/frames/")) {
        usage.frameBytes += size;
      }
    }
    token = out.IsTruncated ? out.NextContinuationToken : undefined;
  } while (token);

  let keyMarker: string | undefined;
  let uploadIdMarker: string | undefined;
  do {
    const out = await client.send(
      new ListMultipartUploadsCommand({
        Bucket: bucket,
        Prefix: prefix,
        KeyMarker: keyMarker,
        UploadIdMarker: uploadIdMarker,
      })
    );
    for (const upload of out.Uploads ?? []) {
      if (!upload.Key || !upload.UploadId) continue;
      let partMarker: string | undefined;
      do {
        const parts = await client.send(
          new ListPartsCommand({
            Bucket: bucket,
            Key: upload.Key,
            UploadId: upload.UploadId,
            PartNumberMarker: partMarker,
          })
        );
        for (const part of parts.Parts ?? []) usage.totalBytes += part.Size ?? 0;
        partMarker = parts.IsTruncated ? parts.NextPartNumberMarker : undefined;
      } while (partMarker);
    }
    keyMarker = out.IsTruncated ? out.NextKeyMarker : undefined;
    uploadIdMarker = out.IsTruncated ? out.NextUploadIdMarker : undefined;
  } while (keyMarker);

  return usage;
}
