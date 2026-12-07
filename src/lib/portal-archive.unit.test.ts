import { describe, expect, it } from "vitest";
import { archiveCounts, archiveDeletable, archivePlatformState } from "@/lib/portal-archive";
import { firstCaptionLine } from "@/lib/portal-format";
import { validateDuplicateCheck, validateUploadFiles, validateYoutubeTitle } from "@/lib/portal-validation";
import {
  ARCHIVE_QUEUE_RESERVE_BYTES,
  STORAGE_QUOTA_BYTES,
  archiveUploadBlockedReason,
  archiveVideosLeft,
} from "@/lib/storage-usage";

const now = new Date("2026-12-07T12:00:00Z");
const tz = "Europe/Istanbul";
const pub = (platform: string, status: "claimed" | "uploading" | "published" | "failed" | "failed_permanent", at?: string) => ({
  platform,
  status,
  publishedAt: at ? new Date(at) : null,
});

describe("archiveCounts", () => {
  it("platform başına işi bitmiş (çıkmış ya da kalıcı reddedilmiş) videoyu sayar", () => {
    const counts = archiveCounts([
      { publications: [pub("youtube", "published", "2026-12-01T09:00:00Z"), pub("tiktok", "uploading")] },
      { publications: [pub("youtube", "failed_permanent")] },
      { publications: [pub("youtube", "failed")] },
      { publications: [] },
    ]);
    expect(counts).toEqual({ total: 4, youtube: 2, tiktok: 0 });
  });
});

describe("archivePlatformState", () => {
  it("kısa durum metinleri", () => {
    expect(archivePlatformState([], "youtube", tz, now)).toBe("bekliyor");
    expect(archivePlatformState([pub("youtube", "claimed")], "youtube", tz, now)).toBe("yükleniyor");
    expect(archivePlatformState([pub("youtube", "published", "2026-12-07T08:00:00Z")], "youtube", tz, now)).toBe("bugün");
    expect(archivePlatformState([pub("youtube", "failed")], "youtube", tz, now)).toBe("yeniden denenecek");
    expect(archivePlatformState([pub("youtube", "failed_permanent")], "youtube", tz, now)).toBe("kabul etmedi");
    // Başka platformun kaydı bu platformu etkilemez.
    expect(archivePlatformState([pub("youtube", "published", "2026-12-07T08:00:00Z")], "tiktok", tz, now)).toBe("bekliyor");
  });

  it("silinebilirlik: yalnızca hiçbir yere gitmemiş, taslak olmayan video", () => {
    expect(archiveDeletable({ status: "pending", publications: [] })).toBe(true);
    expect(archiveDeletable({ status: "pending", publications: [{}] })).toBe(false);
    expect(archiveDeletable({ status: "draft", publications: [] })).toBe(false);
  });
});

describe("arşiv kapasitesi", () => {
  const limit = STORAGE_QUOTA_BYTES - ARCHIVE_QUEUE_RESERVE_BYTES;
  it("kuyruk payı düşülmüş sınıra kadar geçer, üstü kaç video sığdığını söyler", () => {
    expect(archiveUploadBlockedReason(limit - 10, 10, 50)).toBeNull();
    expect(archiveUploadBlockedReason(limit - 100, 101, 50)).toMatch(/yaklaşık 2 video/);
    expect(archiveUploadBlockedReason(limit, 1, 50)).toMatch(/Arşiv alanı dolu/);
  });

  it("kaç video daha sığar: negatif olmaz", () => {
    expect(archiveVideosLeft(limit - 250, 50)).toBe(5);
    expect(archiveVideosLeft(STORAGE_QUOTA_BYTES, 50)).toBe(0);
  });
});

describe("yükleme hedefi", () => {
  const files = [{ contentType: "video/mp4", size: 10 }];
  it("alan yoksa kuyruk, arşiv kabul, bilinmeyen 400", () => {
    expect(validateUploadFiles({ files })).toMatchObject({ ok: true, target: "queue" });
    expect(validateUploadFiles({ files, target: "archive" })).toMatchObject({ ok: true, target: "archive" });
    expect(validateUploadFiles({ files, target: "youtube" })).toMatchObject({ ok: false, field: "target" });
    expect(validateDuplicateCheck({ files: [{ size: 1 }], target: "archive" })).toMatchObject({ target: "archive" });
    expect(validateDuplicateCheck({ files: [{ size: 1 }], target: 3 })).toMatchObject({ ok: false, field: "target" });
  });
});

describe("validateYoutubeTitle", () => {
  it("boşlukları sadeleştirir, boşu null yapar, sınır ve < > denetlenir", () => {
    expect(validateYoutubeTitle("  Present   perfect  ")).toEqual({ ok: true, value: "Present perfect" });
    expect(validateYoutubeTitle("   ")).toEqual({ ok: true, value: null });
    expect(validateYoutubeTitle(null)).toEqual({ ok: true, value: null });
    expect(validateYoutubeTitle("x".repeat(100))).toMatchObject({ ok: true });
    expect(validateYoutubeTitle("x".repeat(101))).toMatchObject({ ok: false, field: "youtubeTitle" });
    expect(validateYoutubeTitle("a > b")).toMatchObject({ ok: false });
    expect(validateYoutubeTitle(5)).toMatchObject({ ok: false });
  });
});

describe("firstCaptionLine", () => {
  it("hashtag olmayan ilk dolu satır", () => {
    expect(firstCaptionLine("\n#ingilizce\nMake mi do mu?\nDevamı")).toBe("Make mi do mu?");
    expect(firstCaptionLine("#a #b")).toBe("");
  });
});
