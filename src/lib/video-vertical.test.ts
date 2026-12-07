import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ffmpegPath from "ffmpeg-static";

// R2 yerine bir klasör: anahtar → dosya. Kodlamanın kendisi GERÇEK ffmpeg'le
// koşuyor — bant, dönüş ve süre davranışı taklitle sınanamazdı.
const store = new Map<string, string>();
let dir: string;

vi.mock("@/lib/storage-r2", () => ({
  headObject: vi.fn(async (key: string) => (store.has(key) ? { size: 1, contentType: "video/mp4" } : null)),
  downloadObjectToFile: vi.fn(async (key: string, path: string) => {
    copyFileSync(store.get(key)!, path);
  }),
  uploadFileAsObject: vi.fn(async (key: string, path: string) => {
    const kept = join(dir, key.replace(/\//g, "_"));
    copyFileSync(path, kept);
    store.set(key, kept);
  }),
}));

import { uploadFileAsObject } from "@/lib/storage-r2";
import {
  displaySize,
  needsVerticalPad,
  parseVideoGeometry,
  verticalKey,
  youtubeSourceKey,
} from "@/lib/video-vertical";

const bin = ffmpegPath as unknown as string;

/** Küçük, sesli deneme videosu (hızlı kodlansın diye düşük çözünürlük). */
function makeVideo(name: string, width: number, height: number, extra: string[] = []): string {
  const path = join(dir, name);
  execFileSync(bin, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=15`,
    "-f", "lavfi", "-i", "sine=frequency=440",
    "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    ...extra,
    path,
  ]);
  return path;
}

function probeSize(path: string): { width: number; height: number } {
  let stderr = "";
  try {
    execFileSync(bin, ["-hide_banner", "-i", path], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    stderr = String((error as { stderr?: Buffer }).stderr ?? "");
  }
  return displaySize(parseVideoGeometry(stderr)!);
}

/** Karenin en üst ortasındaki pikselin rengi (beyaz bant mı). */
function topPixel(path: string): number[] {
  const raw = execFileSync(bin, [
    "-hide_banner", "-loglevel", "error", "-i", path,
    "-vf", "crop=2:2:iw/2:4", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]);
  return [...raw.subarray(0, 3)];
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "dikey-test-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  store.clear();
  vi.mocked(uploadFileAsObject).mockClear();
});

describe("parseVideoGeometry / needsVerticalPad", () => {
  it("akış satırından boyut, displaymatrix'ten dönüş", () => {
    const stderr = [
      "  Stream #0:0[0x1](und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, bt709), 1920x1080, 9000 kb/s, 30 fps",
      "      Metadata:",
      "        handler_name    : Core Media Video",
      "      Side data:",
      "        displaymatrix: rotation of -90.00 degrees",
      "  Stream #0:1[0x2](und): Audio: aac (LC)",
    ].join("\n");
    const geometry = parseVideoGeometry(stderr)!;
    expect(geometry).toEqual({ width: 1920, height: 1080, rotation: -90 });
    // iPhone dikey kaydı: yatay saklanmış, döndürülünce 9:16 — banda girmez.
    expect(needsVerticalPad(displaySize(geometry))).toBe(false);
  });

  it("kare ve 4:5 çevrilir, 9:16 ve daha uzunu çevrilmez", () => {
    expect(needsVerticalPad({ width: 1080, height: 1080 })).toBe(true);
    expect(needsVerticalPad({ width: 1080, height: 1350 })).toBe(true);
    expect(needsVerticalPad({ width: 1080, height: 1920 })).toBe(false);
    expect(needsVerticalPad({ width: 720, height: 1280 })).toBe(false);
    expect(needsVerticalPad({ width: 0, height: 0 })).toBe(false);
  });

  it("çevrilmiş kopyanın anahtarı orijinalin yanında", () => {
    expect(verticalKey("clients/c1/videos/p1.mov")).toBe("clients/c1/videos/p1.dikey.mp4");
    expect(verticalKey("clients/c1/videos/p1.mp4")).toBe("clients/c1/videos/p1.dikey.mp4");
  });
});

describe.runIf(existsSync(bin))("youtubeSourceKey — gerçek ffmpeg", () => {
  it("kare video 1080×1920'ye, üstü beyaz bantla çevrilip yanına yazılır", async () => {
    store.set("clients/c1/videos/kare.mp4", makeVideo("kare.mp4", 240, 240));

    const source = await youtubeSourceKey("clients/c1/videos/kare.mp4", { resume: false, timeoutMs: 60_000 });

    expect(source).toEqual({ key: "clients/c1/videos/kare.dikey.mp4", converted: true });
    const out = store.get(source.key)!;
    expect(probeSize(out)).toEqual({ width: 1080, height: 1920 });
    const [r, g, b] = topPixel(out);
    expect(Math.min(r, g, b)).toBeGreaterThan(235);
  }, 60_000);

  it("zaten dikey video olduğu gibi gider, kopya yazılmaz", async () => {
    store.set("clients/c1/videos/dikey.mp4", makeVideo("dikey.mp4", 180, 320));
    const source = await youtubeSourceKey("clients/c1/videos/dikey.mp4", { resume: false, timeoutMs: 60_000 });
    expect(source).toEqual({ key: "clients/c1/videos/dikey.mp4", converted: false });
    expect(uploadFileAsObject).not.toHaveBeenCalled();
  }, 60_000);

  it("dönüş bilgisiyle saklanan dikey video yatay sanılmaz", async () => {
    // 320×180 saklanmış + 90° döndür = ekranda 180×320 (dikey).
    store.set("clients/c1/videos/donuk.mp4", makeVideo("donuk.mp4", 320, 180));
    // Dönüş bilgisi ayrı bir remux adımıyla eklenir (iPhone kaydının taklidi).
    const rotated = join(dir, "donuk-rot.mp4");
    execFileSync(bin, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-display_rotation", "90", "-i", store.get("clients/c1/videos/donuk.mp4")!,
      "-c", "copy", rotated,
    ]);
    store.set("clients/c1/videos/donuk.mp4", rotated);

    const source = await youtubeSourceKey("clients/c1/videos/donuk.mp4", { resume: false, timeoutMs: 60_000 });
    expect(source.converted).toBe(false);
  }, 60_000);

  it("çevrilmiş kopya varsa yeniden kodlanmaz; açık oturumda yeni çevirme yapılmaz", async () => {
    store.set("clients/c1/videos/a.mp4", makeVideo("a.mp4", 240, 240));
    store.set("clients/c1/videos/a.dikey.mp4", store.get("clients/c1/videos/a.mp4")!);
    expect(await youtubeSourceKey("clients/c1/videos/a.mp4", { resume: false, timeoutMs: 60_000 })).toEqual({
      key: "clients/c1/videos/a.dikey.mp4",
      converted: true,
    });

    store.set("clients/c1/videos/b.mp4", makeVideo("b.mp4", 240, 240));
    expect(await youtubeSourceKey("clients/c1/videos/b.mp4", { resume: true, timeoutMs: 60_000 })).toEqual({
      key: "clients/c1/videos/b.mp4",
      converted: false,
    });
    expect(uploadFileAsObject).not.toHaveBeenCalled();
  }, 60_000);

  it("bozuk dosyada throw etmez, orijinale düşer", async () => {
    const broken = join(dir, "bozuk.mp4");
    writeFileSync(broken, "video değil");
    store.set("clients/c1/videos/bozuk.mp4", broken);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await youtubeSourceKey("clients/c1/videos/bozuk.mp4", { resume: false, timeoutMs: 60_000 })).toEqual({
      key: "clients/c1/videos/bozuk.mp4",
      converted: false,
    });
  }, 60_000);
});
