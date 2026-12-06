import { describe, expect, it } from "vitest";
import type { Platform } from "@prisma/client";
import {
  firstPublishedAt,
  instagramReserve,
  pickForPlatform,
  type PickCandidate,
} from "@/lib/platform-pick";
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

function run(platform: Platform, pool: PickCandidate[], slotAt: Date, reserve = 0) {
  const result = pickForPlatform(platform, pool, { slotAt, timezone: IST, reserve });
  if (result) publish(result.post, platform, slotAt);
  return result;
}

describe("pickForPlatform — bölüşüm", () => {
  it("9 taze video, rezervsiz, günde birer slot → 1,4,7 / 2,5,8 / 3,6,9", () => {
    const pool = Array.from({ length: 9 }, (_, i) => video(`v${i + 1}`));
    const got: Record<string, string[]> = { instagram: [], youtube: [], tiktok: [] };
    for (const day of ["07", "08", "09"]) {
      // Aynı gün sıra: Instagram 10:00, YouTube 11:00, TikTok 12:00 (İstanbul).
      got.instagram.push(run("instagram", pool, at(`2026-12-${day}T07:00:00Z`))!.post.id);
      got.youtube.push(run("youtube", pool, at(`2026-12-${day}T08:00:00Z`))!.post.id);
      got.tiktok.push(run("tiktok", pool, at(`2026-12-${day}T09:00:00Z`))!.post.id);
    }
    expect(got).toEqual({
      instagram: ["v1", "v4", "v7"],
      youtube: ["v2", "v5", "v8"],
      tiktok: ["v3", "v6", "v9"],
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
    expect(pickForPlatform("youtube", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, reserve: 0 })!.post.id).toBe("a2");
  });
});

describe("pickForPlatform — aynı gün kuralı (takvim günü, müşteri saat dilimi)", () => {
  const ytAt2330 = at("2026-12-06T20:30:00Z"); // İstanbul 23:30, 6 Ara

  it("23:30'da YouTube'da çıkan video 23:45'te TikTok'a gitmez", () => {
    const pool = [archive("a1", 1)];
    publish(pool[0], "youtube", ytAt2330);
    expect(pickForPlatform("tiktok", pool, { slotAt: at("2026-12-06T20:45:00Z"), timezone: IST, reserve: 0 })).toBeNull();
  });

  it("…ama 00:30'da (ertesi takvim günü) gider — 24 saat beklenmez", () => {
    const pool = [archive("a1", 1)];
    publish(pool[0], "youtube", ytAt2330);
    expect(
      pickForPlatform("tiktok", pool, { slotAt: at("2026-12-06T21:30:00Z"), timezone: IST, reserve: 0 })!.post.id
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
      pickForPlatform("tiktok", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, reserve: 0 })!.post.id
    ).toBe("a2");
  });

  it("Instagram bugün aldıysa YouTube aynı videoyu tekrar olarak bile almaz", () => {
    const pool = [video("v1")];
    publish(pool[0], "instagram", at("2026-12-07T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt: at("2026-12-07T15:00:00Z"), timezone: IST, reserve: 0 })).toBeNull();
    expect(
      pickForPlatform("youtube", pool, { slotAt: at("2026-12-08T07:00:00Z"), timezone: IST, reserve: 0 })
    ).toMatchObject({ post: { id: "v1" }, step: "repeat" });
  });
});

describe("pickForPlatform — Instagram rezervi", () => {
  const slotAt = at("2026-12-07T07:00:00Z");

  it("taze 6, rezerv 6 → YouTube tazeye dokunmaz", () => {
    const pool = Array.from({ length: 6 }, (_, i) => video(`v${i + 1}`));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 6 })).toBeNull();
  });

  it("taze 7, rezerv 6 → YouTube rezervin dışındaki ilk videoyu alır", () => {
    const pool = Array.from({ length: 7 }, (_, i) => video(`v${i + 1}`));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 6 })).toMatchObject({
      post: { id: "v7" },
      step: "fresh",
    });
  });

  it("rezerv yalnızca Instagram'ın alabileceği videoları sayar (caption hazır olmayan sayılmaz)", () => {
    const pool = [video("v1", { captionStatus: "generating" }), video("v2"), video("v3")];
    // Instagram'ın taze havuzu v2, v3; rezerv 1 → v2 ayrılır, YouTube v3.
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 1 })!.post.id).toBe("v3");
  });

  it("rezerv doluyken YouTube tekrara düşer", () => {
    const pool = [video("v1"), video("v2")];
    publish(pool[1], "instagram", at("2026-12-05T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 6 })).toMatchObject({
      post: { id: "v2" },
      step: "repeat",
    });
  });
});

describe("pickForPlatform — tekrar ve uygunluk", () => {
  const slotAt = at("2026-12-10T07:00:00Z");

  it("tekrarda en eski ilk yayın önce", () => {
    const pool = [video("v1"), video("v2")];
    publish(pool[0], "instagram", at("2026-12-05T07:00:00Z"));
    publish(pool[1], "instagram", at("2026-12-03T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 0 })!.post.id).toBe("v2");
  });

  it("dosyası silinmiş video aday değil", () => {
    const pool = [video("v1", { hasFile: false })];
    publish(pool[0], "instagram", at("2026-12-05T07:00:00Z"));
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 0 })).toBeNull();
  });

  it("Instagram arşiv videosunu hiçbir zaman almaz", () => {
    expect(pickForPlatform("instagram", [archive("a1", 1)], { slotAt, timezone: IST, reserve: 0 })).toBeNull();
  });

  it("Instagram, YouTube'da çıkmış ama kendisine gitmemiş videoyu tekrar olarak alır", () => {
    const pool = [video("v1")];
    publish(pool[0], "youtube", at("2026-12-05T07:00:00Z"));
    expect(pickForPlatform("instagram", pool, { slotAt, timezone: IST, reserve: 0 })).toMatchObject({
      post: { id: "v1" },
      step: "repeat",
    });
  });

  it("kuyruk dışına çıkarılan video YouTube/TikTok'a da gitmez", () => {
    const pool = [video("v1", { queuePosition: null })];
    expect(pickForPlatform("youtube", pool, { slotAt, timezone: IST, reserve: 0 })).toBeNull();
  });

  it("Instagram'da yolda ya da hata bekleyen video YouTube'a gitmez", () => {
    expect(pickForPlatform("youtube", [video("v1", { publishStatus: "publishing" })], { slotAt, timezone: IST, reserve: 0 })).toBeNull();
    expect(pickForPlatform("youtube", [video("v1", { publishStatus: "failed" })], { slotAt, timezone: IST, reserve: 0 })).toBeNull();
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
    expect(pickForPlatform("youtube", [a], { slotAt, timezone: IST, reserve: 0 })!.post.id).toBe("a1");
    const b = { ...archive("a1", 1), publications: failed(3) };
    expect(pickForPlatform("youtube", [b], { slotAt, timezone: IST, reserve: 0 })).toBeNull();
  });

  it("kalıcı hata ve yayınlanmış video aynı platformda yeniden seçilmez", () => {
    for (const status of ["failed_permanent", "published", "uploading", "claimed"] as const) {
      const a = archive("a1", 1);
      a.publications.push({ platform: "youtube", status, slotAt: at("2026-12-01T07:00:00Z"), publishedAt: null, attempts: 1 });
      expect(pickForPlatform("youtube", [a], { slotAt, timezone: IST, reserve: 0 })).toBeNull();
    }
  });

  it("hiç aday yok → null", () => {
    expect(pickForPlatform("tiktok", [], { slotAt, timezone: IST, reserve: 0 })).toBeNull();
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
    const got = pickForPlatform("instagram", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, reserve: 0 });
    expect(got!.post.id).toBe(pickNext(pool)!.id);
    expect(got!.post.id).toBe("v6");
  });

  it("kuyruk boşsa ikisi de boş", () => {
    const pool = [video("v1", { publishStatus: "published" })];
    expect(pickForPlatform("instagram", pool, { slotAt: at("2026-12-07T07:00:00Z"), timezone: IST, reserve: 0 })).toBeNull();
    expect(pickNext(pool)).toBeNull();
  });
});

describe("instagramReserve", () => {
  const ig = { slots: ["12:00", "19:00"], timezone: IST, days: [1, 2, 3, 4, 5, 6, 7] };

  it("sabah: bugünün iki slotu + iki gün = 6", () => {
    expect(instagramReserve(ig, at("2026-12-07T07:00:00Z"), true)).toBe(6); // 10:00
  });

  it("akşam 20:00: bugün kalmadı, sonraki iki gün = 4", () => {
    expect(instagramReserve(ig, at("2026-12-07T17:00:00Z"), true)).toBe(4);
  });

  it("aynı ana düşen Instagram slotu da sayılır (temkinli)", () => {
    expect(instagramReserve(ig, at("2026-12-07T09:00:00Z"), true)).toBe(6); // 12:00
  });

  it("yayın günleri seçiliyse yalnızca o günler", () => {
    // 2026-12-07 Pazartesi; yalnızca Pazartesi seçili → 3 günde 2 slot.
    expect(instagramReserve({ ...ig, days: [1] }, at("2026-12-07T07:00:00Z"), true)).toBe(2);
  });

  it("Instagram yayın yapmıyorsa 0", () => {
    expect(instagramReserve(ig, at("2026-12-07T07:00:00Z"), false)).toBe(0);
  });

  it("DST günü de takvim günü sayılır (Berlin, 25 Eki 2026)", () => {
    const berlin = { slots: ["12:00"], timezone: "Europe/Berlin", days: [1, 2, 3, 4, 5, 6, 7] };
    // 24 Eki 08:00 Berlin (UTC+2) → 24, 25 (25 saatlik gün), 26 Eki öğlenleri.
    expect(instagramReserve(berlin, at("2026-10-24T06:00:00Z"), true)).toBe(3);
  });
});
