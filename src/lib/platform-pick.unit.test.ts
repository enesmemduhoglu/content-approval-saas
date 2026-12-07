import { describe, expect, it } from "vitest";
import type { Platform } from "@prisma/client";
import { firstPublishedAt, pickForPlatform, type PickCandidate } from "@/lib/platform-pick";
import { pickNext } from "@/lib/queue";

// Saf fonksiyonlar — DB'ye dokunmaz, saat sabit.
const IST = "Europe/Istanbul"; // UTC+3, DST yok
const at = (iso: string) => new Date(iso);

function video(id: string, over: Partial<PickCandidate> = {}): PickCandidate {
  return {
    id,
    isArchive: false,
    queuePosition: Number(id.replace(/\D/g, "")) || 1,
    archivePosition: null,
    createdAt: at("2026-12-01T00:00:00Z"),
    captionStatus: "ready",
    status: "pending",
    publishStatus: "idle",
    slotAt: null,
    publishedAt: null,
    hasFile: true,
    publications: [],
    ...over,
  };
}

function archive(id: string, position: number): PickCandidate {
  return video(id, {
    isArchive: true,
    queuePosition: null,
    archivePosition: position,
    publishStatus: "published",
    status: "approved",
    // Arşiv videosu Instagram'da ZATEN var; o yayın bu sistemde kayıtlı değil.
    publishedAt: null,
  });
}

/** Seçimi "yayınlandı" olarak işler — bir sonraki seçimin gördüğü dünya. */
function publish(post: PickCandidate, platform: Platform, slotAt: Date): void {
  if (platform === "instagram") {
    post.publishStatus = "published";
    post.status = "approved";
    post.slotAt = slotAt;
    post.publishedAt = slotAt;
    return;
  }
  post.publications.push({ platform, status: "published", slotAt, publishedAt: slotAt, attempts: 1 });
}

function run(platform: Platform, pool: PickCandidate[], slotAt: Date, instagramActive = true) {
  const result = pickForPlatform(platform, pool, { slotAt, timezone: IST, instagramActive });
  if (result) publish(result.post, platform, slotAt);
  return result;
}

describe("pickForPlatform — her video her yere (2026-12-07)", () => {
  it("3 yeni video, günde birer slot: Instagram önce, ertesi günlerde YouTube ve TikTok; aynı gün iki yerde yok", () => {
    const pool = Array.from({ length: 3 }, (_, i) => video(`v${i + 1}`));
    const got: Record<string, (string | null)[]> = { instagram: [], youtube: [], tiktok: [] };
    for (const day of ["07", "08", "09", "10"]) {
      // Aynı gün sıra: Instagram 10:00, YouTube 11:00, TikTok 12:00 (İstanbul).
      got.instagram.push(run("instagram", pool, at(`2026-12-${day}T07:00:00Z`))?.post.id ?? null);
      got.youtube.push(run("youtube", pool, at(`2026-12-${day}T08:00:00Z`))?.post.id ?? null);
      got.tiktok.push(run("tiktok", pool, at(`2026-12-${day}T09:00:00Z`))?.post.id ?? null);
    }
    expect(got).toEqual({
      instagram: ["v1", "v2", "v3", null],
      youtube: [null, "v1", "v2", "v3"],
      tiktok: [null, null, "v1", "v2"],
    });
  });

  it("YouTube önce Instagram'dan geleni alır, sonra arşivi", () => {
    const pool = [archive("a1", 1), video("v1")];
    publish(pool[1], "instagram", at("2026-12-06T07:00:00Z"));
    expect(run("youtube", pool, at("2026-12-07T07:00:00Z"))).toMatchObject({ post: { id: "v1" }, step: "relay" });
    expect(run("youtube", pool, at("2026-12-07T10:00:00Z"))).toMatchObject({ post: { id: "a1" }, step: "archive" });
  });

  it("Instagram yayın yapabiliyorken YouTube yeni videoya dokunmaz", () => {
    const pool = [video("v1"), video("v2")];
    expect(run("youtube", pool, at("2026-12-07T07:00:00Z"))).toBeNull();
  });

  it("Instagram yayın yapamıyorsa (duraklatılmış, bağlı değil) YouTube yeni videoyu kuyruk sırasıyla alır", () => {
    const pool = [video("v2"), video("v1")];
    expect(run("youtube", pool, at("2026-12-07T07:00:00Z"), false)).toMatchObject({
      post: { id: "v1" },
      step: "fresh",
    });
  });

  it("arşiv varken YouTube/TikTok arşivden alır, taze havuza dokunmaz", () => {
    const pool = [archive("a1", 1), video("v1"), video("v2")];
    expect(run("youtube", pool, at("2026-12-07T07:00:00Z"))).toMatchObject({
      post: { id: "a1" },
      step: "archive",
    });
    expect(pool.find((p) => p.id === "v1")!.publications).toEqual([]);
  });

  it("aynı saatte YouTube A1 alır, TikTok A2; ertesi gün yer değiştirir", () => {
    const pool = [archive("a1", 1), archive("a2", 2)];
    const day1 = at("2026-12-07T07:00:00Z");
    expect(run("youtube", pool, day1)!.post.id).toBe("a1");
    expect(run("tiktok", pool, day1)!.post.id).toBe("a2");
    const day2 = at("2026-12-08T07:00:00Z");
    expect(run("youtube", pool, day2)!.post.id).toBe("a2");
    expect(run("tiktok", pool, day2)!.post.id).toBe("a1");
  });

  it("arşiv sırası `archivePosition`, eşitlikte yükleme anı", () => {
    const later = { ...archive("a1", 5), createdAt: at("2026-12-02T00:00:00Z") };
    const pool = [later, archive("a2", 1), archive("a3", 5)];
    expect(pickForPlatform("youtube", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, instagramActive: true })!.post.id).toBe("a2");
  });
});

describe("pickForPlatform — aynı gün kuralı (takvim günü, müşteri saat dilimi)", () => {
  const ytAt2330 = at("2026-12-06T20:30:00Z"); // İstanbul 23:30, 6 Ara

  it("23:30'da YouTube'da çıkan video 23:45'te TikTok'a gitmez", () => {
    const pool = [archive("a1", 1)];
    publish(pool[0], "youtube", ytAt2330);
    expect(pickForPlatform("tiktok", pool, { slotAt: at("2026-12-06T20:45:00Z"), timezone: IST, instagramActive: true })).toBeNull();
  });

  it("…ama 00:30'da (ertesi takvim günü) gider — 24 saat beklenmez", () => {
    const pool = [archive("a1", 1)];
    publish(pool[0], "youtube", ytAt2330);
    expect(
      pickForPlatform("tiktok", pool, { slotAt: at("2026-12-06T21:30:00Z"), timezone: IST, instagramActive: true })!.post.id
    ).toBe("a1");
  });

  it("aynı gün ayrılmış (henüz yüklenmemiş) video da sayılır", () => {
    const pool = [archive("a1", 1), archive("a2", 2)];
    pool[0].publications.push({
      platform: "youtube",
      status: "claimed",
      slotAt: at("2026-12-07T07:00:00Z"),
      publishedAt: null,
      attempts: 0,
    });
    expect(
      pickForPlatform("tiktok", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, instagramActive: true })!.post.id
    ).toBe("a2");
  });

  it("Instagram bugün aldıysa YouTube aynı videoyu bugün almaz, ertesi gün alır", () => {
    const pool = [video("v1")];
    publish(pool[0], "instagram", at("2026-12-07T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt: at("2026-12-07T15:00:00Z"), timezone: IST, instagramActive: true })).toBeNull();
    expect(
      pickForPlatform("youtube", pool, { slotAt: at("2026-12-08T07:00:00Z"), timezone: IST, instagramActive: true })
    ).toMatchObject({ post: { id: "v1" }, step: "relay" });
  });
});

describe("pickForPlatform — aktarma ve uygunluk", () => {
  const slotAt = at("2026-12-10T07:00:00Z");

  it("aktarmada en eski ilk yayın önce", () => {
    const pool = [video("v1"), video("v2")];
    publish(pool[0], "instagram", at("2026-12-05T07:00:00Z"));
    publish(pool[1], "instagram", at("2026-12-03T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, instagramActive: true })!.post.id).toBe("v2");
  });

  it("dosyası silinmiş video aday değil", () => {
    const pool = [video("v1", { hasFile: false })];
    publish(pool[0], "instagram", at("2026-12-05T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, instagramActive: true })).toBeNull();
  });

  it("Instagram arşiv videosunu hiçbir zaman almaz", () => {
    expect(pickForPlatform("instagram", [archive("a1", 1)], { slotAt, timezone: IST, instagramActive: true })).toBeNull();
  });

  it("Instagram, YouTube'da çıkmış ama kendisine gitmemiş videoyu tekrar olarak alır", () => {
    const pool = [video("v1")];
    publish(pool[0], "youtube", at("2026-12-05T07:00:00Z"));
    expect(pickForPlatform("instagram", pool, { slotAt, timezone: IST, instagramActive: true })).toMatchObject({
      post: { id: "v1" },
      step: "repeat",
    });
  });

  it("kuyruk dışına çıkarılan video YouTube/TikTok'a da gitmez", () => {
    const pool = [video("v1", { queuePosition: null })];
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, instagramActive: true })).toBeNull();
  });

  it("Instagram'da yolda ya da hata bekleyen video YouTube'a gitmez", () => {
    expect(pickForPlatform("youtube", [video("v1", { publishStatus: "publishing" })], { slotAt, timezone: IST, instagramActive: true })).toBeNull();
    expect(pickForPlatform("youtube", [video("v1", { publishStatus: "failed" })], { slotAt, timezone: IST, instagramActive: true })).toBeNull();
  });

  it("geçici hata: 3 denemeye kadar yeniden aday, 3'te değil", () => {
    const failed = (attempts: number) =>
      archive("a1", 1).publications.concat({
        platform: "youtube",
        status: "failed",
        slotAt: at("2026-12-08T07:00:00Z"),
        publishedAt: null,
        attempts,
      });
    const a = { ...archive("a1", 1), publications: failed(2) };
    expect(pickForPlatform("youtube", [a], { slotAt, timezone: IST, instagramActive: true })!.post.id).toBe("a1");
    const b = { ...archive("a1", 1), publications: failed(3) };
    expect(pickForPlatform("youtube", [b], { slotAt, timezone: IST, instagramActive: true })).toBeNull();
  });

  it("kalıcı hata ve yayınlanmış video aynı platformda yeniden seçilmez", () => {
    for (const status of ["failed_permanent", "published", "uploading", "claimed"] as const) {
      const a = archive("a1", 1);
      a.publications.push({ platform: "youtube", status, slotAt: at("2026-12-01T07:00:00Z"), publishedAt: null, attempts: 1 });
      expect(pickForPlatform("youtube", [a], { slotAt, timezone: IST, instagramActive: true })).toBeNull();
    }
  });

  it("hiç aday yok → null", () => {
    expect(pickForPlatform("tiktok", [], { slotAt, timezone: IST, instagramActive: true })).toBeNull();
  });

  it("duplicate'te yayın anı boşsa en eski sayılır", () => {
    const v = video("v1", { publishStatus: "duplicate", publishedAt: null });
    expect(firstPublishedAt(v)).toEqual(new Date(0));
  });
});

describe("pickForPlatform — Instagram dalı bugünkü pickNext ile aynı", () => {
  it("başka platform yokken pickNext'in seçtiğini seçer", () => {
    const pool = [
      video("v1", { captionStatus: "generating" }),
      video("v2", { publishStatus: "failed" }),
      video("v3", { status: "rejected" }),
      video("v4", { status: "draft" }),
      video("v5", { queuePosition: 5 }),
      video("v6", { queuePosition: 4.5 }),
    ];
    const got = pickForPlatform("instagram", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, instagramActive: true });
    expect(got!.post.id).toBe(pickNext(pool)!.id);
    expect(got!.post.id).toBe("v6");
  });

  it("kuyruk boşsa ikisi de boş", () => {
    const pool = [video("v1", { publishStatus: "published" })];
    expect(pickForPlatform("instagram", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, instagramActive: true })).toBeNull();
    expect(pickNext(pool)).toBeNull();
  });
});
