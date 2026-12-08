import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadObjectToFile, headObject, uploadFileAsObject } from "@/lib/storage-r2";

/**
 * YouTube'a gitmeden önce kare / 4:5 videoyu 9:16'ya çevirme (2026-12-07
 * kullanıcı kararı: üst ve alta BEYAZ bant).
 *
 * **2026-12-08'den beri KULLANILMIYOR.** Kullanıcı, kare videonun Shorts'taki
 * özgün hâlini bantlı hâlinden daha iyi buldu; YouTube ve TikTok işçisi
 * (`platform-upload.ts`) özgün dosyayı yüklüyor. Modül ve testi geri dönüş
 * yolu olarak duruyor; R2'de kalan `.dikey.mp4` kopyalarını saklama yine
 * orijinalle birlikte siliyor (`media-retention.ts`). Bir daha açılmayacaksa
 * `ffmpeg-static` ve `next.config.ts`teki izleme kaydıyla birlikte kaldırılabilir.
 *
 * Neden: YouTube videoyu dosyası nasılsa öyle gösteriyor. Arşivdeki eski
 * Instagram videoları çoğunlukla kare; Shorts oynatıcısında "kalın" bir kutu
 * olarak çıkıyorlardı, müşterinin elle yüklediği 9:16 videolar ise ekranı
 * dolduruyordu. API'de "dikey göster" diye bir ayar yok — dosyanın kendisi
 * dikey olmalı. Videolar beyaz kâğıt üzerinde el yazısı; beyaz bant kâğıdın
 * uzantısı gibi duruyor, hiçbir yazı kesilmiyor (kırpmanın aksine).
 *
 * Çevrilen dosya R2'ye ORİJİNALİN YANINA yazılır (`verticalKey`), yerine değil:
 *   • yükleme işçisi süre dolunca kendine devam mesajı atıyor; devam eden
 *     çağrı aynı baytları okumalı — /tmp bir sonraki çağrıda yok;
 *   • Instagram ve portal oynatıcısı orijinali kullanmaya devam ediyor.
 * Saklama süresi dolunca ikisi birlikte silinir (`media-retention.ts`).
 *
 * Hiçbir koşulda throw etmez: çevirme bir iyileştirme, kapı değil. ffmpeg
 * yoksa, dosya okunamazsa ya da kodlama patlarsa orijinal yüklenir ve iz
 * log'a düşer — video yine YouTube'a gider.
 */

/** 9:16'ya bu kadar yakın olan video olduğu gibi gider (yeniden kodlama kalite kaybı). */
const VERTICAL_TOLERANCE = 0.05;
const TARGET = { width: 1080, height: 1920 };

export type VideoGeometry = { width: number; height: number; rotation: number };

/**
 * `ffmpeg -i` çıktısından ilk video akışının boyutu ve dönüşü. iPhone dikey
 * videoyu yatay kaydedip "90° döndür" bilgisi ekliyor; o bilgi olmadan dikey
 * video yatay sanılır ve gereksiz yere banda girerdi.
 */
export function parseVideoGeometry(stderr: string): VideoGeometry | null {
  const lines = stderr.split(/\r?\n/);
  const index = lines.findIndex((line) => /Stream #\d+:\d+.*: Video:/.test(line));
  if (index < 0) return null;
  const size = lines[index].match(/, (\d{2,5})x(\d{2,5})[ ,[]/);
  if (!size) return null;
  let rotation = 0;
  // Dönüş bilgisi akış satırının altındaki "rotate" ya da "displaymatrix" satırında.
  for (const line of lines.slice(index + 1, index + 12)) {
    if (/Stream #\d+:\d+/.test(line)) break;
    const rotate = line.match(/rotate\s*:\s*(-?\d+)/) ?? line.match(/rotation of (-?\d+(?:\.\d+)?) degrees/);
    if (rotate) {
      rotation = Math.round(Number(rotate[1]));
      break;
    }
  }
  return { width: Number(size[1]), height: Number(size[2]), rotation };
}

/** Ekranda görünen boyut: ±90° dönüşte en ve boy yer değiştirir. */
export function displaySize(geometry: VideoGeometry): { width: number; height: number } {
  const quarter = Math.abs(geometry.rotation) % 180 === 90;
  return quarter
    ? { width: geometry.height, height: geometry.width }
    : { width: geometry.width, height: geometry.height };
}

/** 9:16 değilse (kare, 4:5, yatay) bantla çevrilmeli. */
export function needsVerticalPad(size: { width: number; height: number }): boolean {
  if (size.width <= 0 || size.height <= 0) return false;
  const ratio = size.height / size.width;
  return ratio < TARGET.height / TARGET.width - VERTICAL_TOLERANCE;
}

/**
 * Kodlama argümanları: videoyu 1080×1920'nin içine sığdır (oran korunur),
 * kalanı ortalayarak beyazla doldur. `veryfast` + CRF 20: Vercel'in tek
 * çekirdeğinde 90 saniyelik video bir–iki dakikada biter, kalite YouTube'un
 * kendi yeniden kodlamasından önce gözle fark edilmez. `+faststart`: moov
 * başta, YouTube işlemeye hemen başlar. Ses AAC'e çevrilir (iPhone kaydı
 * zaten AAC; başka kodekle gelen nadir dosya da kabul edilsin).
 */
export function verticalPadArgs(input: string, output: string): string[] {
  const { width, height } = TARGET;
  return [
    "-hide_banner",
    "-y",
    "-i",
    input,
    "-vf",
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=white,setsar=1`,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    output,
  ];
}

/** Çevrilmiş kopyanın anahtarı: orijinalin yanında, ".dikey.mp4" uzantısıyla. */
export function verticalKey(videoKey: string): string {
  return videoKey.replace(/\.[A-Za-z0-9]+$/, "") + ".dikey.mp4";
}

/** `ffmpeg-static` ikili dosyasının yolu; paket ya da ikili yoksa `null`. */
async function ffmpegPath(): Promise<string | null> {
  try {
    const mod = (await import("ffmpeg-static")) as unknown as { default?: string | null };
    const path = mod.default ?? (mod as unknown as string | null);
    if (!path) return null;
    const { existsSync } = await import("node:fs");
    return existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      // Yalnız son kısım tutulur: uzun kodlamada ilerleme satırları belleği şişirmesin.
      stderr = (stderr + chunk.toString()).slice(-64_000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stderr });
    });
  });
}

export type VerticalSource = { key: string; converted: boolean };

/**
 * YouTube'a yüklenecek dosyanın anahtarı. Çevrilmiş kopya zaten varsa o
 * (önceki deneme yaptı); yoksa gerekiyorsa şimdi çevrilir. `resume` doğruysa
 * (YouTube yükleme oturumu açık) yeni çevirme YAPILMAZ: açık oturum belirli
 * bir dosyanın baytlarını bekliyor, dosya değiştirilemez.
 */
export async function youtubeSourceKey(
  videoKey: string,
  opts: { resume: boolean; timeoutMs: number }
): Promise<VerticalSource> {
  const derived = verticalKey(videoKey);
  try {
    if (await headObject(derived)) return { key: derived, converted: true };
    if (opts.resume) return { key: videoKey, converted: false };

    const bin = await ffmpegPath();
    if (!bin) {
      console.error("[video-vertical] ffmpeg bulunamadı — video olduğu gibi yükleniyor");
      return { key: videoKey, converted: false };
    }
    const dir = await mkdtemp(join(tmpdir(), "dikey-"));
    try {
      const input = join(dir, "kaynak");
      const output = join(dir, "dikey.mp4");
      await downloadObjectToFile(videoKey, input);
      // `ffmpeg -i` çıkışı hata koduyla biter (çıktı dosyası yok); bilgi stderr'de.
      const probe = await run(bin, ["-hide_banner", "-i", input], 30_000);
      const geometry = parseVideoGeometry(probe.stderr);
      if (!geometry || !needsVerticalPad(displaySize(geometry))) {
        return { key: videoKey, converted: false };
      }
      const encoded = await run(bin, verticalPadArgs(input, output), opts.timeoutMs);
      if (encoded.code !== 0) {
        console.error("[video-vertical] kodlama başarısız:", encoded.stderr.slice(-500));
        return { key: videoKey, converted: false };
      }
      await uploadFileAsObject(derived, output, "video/mp4");
      return { key: derived, converted: true };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (error) {
    console.error("[video-vertical] dikey çevrilemedi — video olduğu gibi yükleniyor:", (error as Error).message);
    return { key: videoKey, converted: false };
  }
}
