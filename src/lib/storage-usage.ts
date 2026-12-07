import type { PrefixUsage } from "@/lib/storage-r2";

/**
 * Portal depolama göstergesi (Ayarlar) ve yükleme tavanı — saf kurallar ve metinler.
 *
 * Kota 9 GB: R2 ücretsiz katmanı 10 GB, 1 GB pay — tavan say-sonra-yaz
 * (eşzamanlı iki seçim birlikte geçebilir) ve kareler bayt bayt
 * öngörülemiyor; pay bunların ücretli katmana taşmasını önlüyor. Bu
 * doluluğa ulaşınca yeni yükleme KAPANIR (K35, 2026-11-24; K31'in "engelleme
 * yok" kararını ve günlük adet tavanını değiştirdi). Gösterge aynı sayıyı
 * gösteriyor ki "yaklaşık N video daha sığar" gerçekten yüklenebilecek
 * sayı olsun.
 *
 * Bucket'ın tamamı bu; tek müşteri olduğu için müşterinin payı da bu (ikinci
 * müşteri gelirse kota bölünmeli). Tavan bu yüzden bucket'ın tamamına,
 * gösterge müşterinin önekine bakıyor — bugün ikisi aynı sayı.
 *
 * Birimler 1000 tabanlı (GB = 10⁹ bayt): Cloudflare paneli de böyle sayıyor,
 * iki sayı yan yana konunca tutsun.
 */

export const STORAGE_QUOTA_BYTES = 9 * 1000 ** 3;

/**
 * Yükleme tavanı: seçilen dosyalar mevcut dolulukla birlikte kotaya sığıyor
 * mu. `null` = sığıyor; değilse kullanıcıya gösterilecek metin. Boyutlar
 * istemcinin beyanı — `complete` gerçek boyutu yalnızca 300 MB üst sınırına
 * karşı doğruluyor, yani beyanı küçük gösteren bir istemci tavanı bir
 * seçimlik aşabilir; sonraki seçim R2'deki gerçek doluluğu görür.
 */
export function uploadBlockedReason(usedBytes: number, incomingBytes: number): string | null {
  if (usedBytes + incomingBytes <= STORAGE_QUOTA_BYTES) return null;
  const quota = `${STORAGE_QUOTA_BYTES / 1000 ** 3} GB`;
  if (usedBytes >= STORAGE_QUOTA_BYTES) {
    return `Depolama alanı doldu (${quota}). Yeni video yüklemek için kuyruk dışındaki videoları silebilirsin.`;
  }
  return `Seçtiğin videolar depolamaya sığmıyor: ${formatStorage(STORAGE_QUOTA_BYTES - usedBytes)} boş yer var, seçim ${formatStorage(incomingBytes)}. Daha az video seç.`;
}

/**
 * Ortalamayı üç videodan azına dayandırmak yanıltır (tek 26 MB'lık video
 * "380 video daha" dedirtir). 28 Eyl'deki 18 videonun ortalaması ~73 MB.
 */
export const TYPICAL_POST_BYTES = 75 * 1000 ** 2;
const MIN_SAMPLE = 3;

/** Bu orandan sonra "Yer azalıyor". */
const WARN_RATIO = 0.8;

export type StorageLevel = "ok" | "warn" | "full";

export type StorageView = {
  usedLabel: string;
  quotaLabel: string;
  /** 0–100, çubuğun genişliği; kotayı aşınca 100'de durur. */
  percent: number;
  level: StorageLevel;
  videosLeft: number;
  line: string;
};

const oneDecimal = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** "1,4 GB"; 1 GB altında "940 MB" ("0,9 GB" okunması zor). */
export function formatStorage(bytes: number): string {
  if (bytes < 1000 ** 3) return `${Math.round(bytes / 1000 ** 2)} MB`;
  return `${oneDecimal.format(bytes / 1000 ** 3)} GB`;
}

/**
 * Bir postun ortalama yeri: video + kareleri. Kareler kapak dahil kalıcı
 * olduğu için (yayından sonra kapak kalır) toplamı video sayısına bölmek
 * payı hafifçe büyütür — "kaç video daha" iyimser değil, temkinli çıkar.
 */
export function averagePostBytes(usage: PrefixUsage): number {
  if (usage.videoCount < MIN_SAMPLE) return TYPICAL_POST_BYTES;
  return (usage.videoBytes + usage.frameBytes) / usage.videoCount;
}

export function storageView(usage: PrefixUsage): StorageView {
  const used = usage.totalBytes;
  const free = Math.max(0, STORAGE_QUOTA_BYTES - used);
  const videosLeft = Math.floor(free / averagePostBytes(usage));
  const ratio = used / STORAGE_QUOTA_BYTES;
  const level: StorageLevel =
    ratio >= 1 || videosLeft === 0 ? "full" : ratio >= WARN_RATIO ? "warn" : "ok";

  const line =
    level === "full"
      ? "Yer doldu, yeni video yüklenemez. Kuyruk dışındaki videoları silebilirsin."
      : level === "warn"
        ? `Yer azalıyor · yaklaşık ${videosLeft} video daha sığar`
        : `Yaklaşık ${videosLeft} video daha sığar`;

  return {
    usedLabel: formatStorage(used),
    // "10,0 GB" değil: kota tam sayı, ondalığı gürültü.
    quotaLabel: `${STORAGE_QUOTA_BYTES / 1000 ** 3} GB`,
    percent: Math.min(100, Math.round(ratio * 1000) / 10),
    level,
    videosLeft,
    line,
  };
}

// ─── V13c — arşiv kapasitesi ────────────────────────────────────────────────

/**
 * Arşive yükleme bu kadarlık yeri KUYRUĞA bırakır (K37, ~25 video). Arşiv
 * yalnızca boş alanla sınırlı ve TikTok'u beklerken birikiyor; pay olmasa
 * eski videolar bucket'ı doldurup yeni videonun yüklenmesini kilitlerdi.
 * Kuyruk yüklemesi bugünkü gibi yalnızca 9 GB'a bakar — arşiv kuyruğu
 * hiçbir zaman kapatamaz.
 */
export const ARCHIVE_QUEUE_RESERVE_BYTES = 2 * 1000 ** 3;
const ARCHIVE_LIMIT_BYTES = STORAGE_QUOTA_BYTES - ARCHIVE_QUEUE_RESERVE_BYTES;

/** Arşiv yüklemesinin tavanı; `null` = sığıyor. Metin "kaç video" diye konuşur. */
export function archiveUploadBlockedReason(
  usedBytes: number,
  incomingBytes: number,
  averageBytes: number
): string | null {
  if (usedBytes + incomingBytes <= ARCHIVE_LIMIT_BYTES) return null;
  const left = archiveVideosLeft(usedBytes, averageBytes);
  if (left === 0) {
    return "Arşiv alanı dolu. YouTube ve TikTok'ta çıkan videolar silindikçe yer açılır.";
  }
  return `Seçtiğin videolar arşive sığmıyor: yer yaklaşık ${left} video kadar. Daha az video seç.`;
}

/** Arşive kabaca kaç video daha sığar (kuyruk payı düşülmüş). */
export function archiveVideosLeft(usedBytes: number, averageBytes: number): number {
  return Math.max(0, Math.floor((ARCHIVE_LIMIT_BYTES - usedBytes) / averageBytes));
}
