import { describe, expect, it } from "vitest";
import { validatePlatformSchedule } from "@/lib/portal-validation";

const limits = { youtube: 6, tiktok: 6 };
const v = (body: unknown) => validatePlatformSchedule(body, limits);
const ALL = [1, 2, 3, 4, 5, 6, 7];

describe("validatePlatformSchedule", () => {
  it("geçerli günleri ve saatleri sıralar", () => {
    expect(v({ platform: "youtube", days: [5, 1, 3], slots: ["19:00", "10:00"] })).toEqual({
      ok: true,
      value: { platform: "youtube", days: [1, 3, 5], slots: ["10:00", "19:00"] },
    });
  });

  it("platform ve saat biçimi denetlenir", () => {
    expect(v({ platform: "instagram", days: ALL, slots: ["10:00"] })).toMatchObject({ field: "platform" });
    expect(v({ platform: "youtube", days: ALL, slots: ["25:00"] })).toMatchObject({ field: "slots" });
    expect(v({ platform: "youtube", days: ALL, slots: ["10:00", "10:00"] })).toMatchObject({ field: "slots" });
  });

  it("gün listesi zorunlu, 1–7 arası ve tekrarsız", () => {
    expect(v({ platform: "youtube", slots: ["10:00"] })).toMatchObject({ field: "days" });
    expect(v({ platform: "youtube", days: [0, 1], slots: ["10:00"] })).toMatchObject({ field: "days" });
    expect(v({ platform: "youtube", days: [8], slots: ["10:00"] })).toMatchObject({ field: "days" });
    expect(v({ platform: "youtube", days: [1.5], slots: ["10:00"] })).toMatchObject({ field: "days" });
    expect(v({ platform: "youtube", days: [2, 2], slots: ["10:00"] })).toMatchObject({ field: "days" });
  });

  it("boş gün ya da boş saat geçerli — kapatmanın yolu bu (aç/kapa anahtarı yok)", () => {
    expect(v({ platform: "youtube", days: [], slots: ["10:00"] })).toMatchObject({ ok: true });
    expect(v({ platform: "youtube", days: ALL, slots: [] })).toMatchObject({ ok: true });
  });

  it("eski istemcinin `enabled` alanı yok sayılır, günsüz istek reddedilir", () => {
    expect(v({ platform: "youtube", enabled: true, slots: ["10:00"] })).toMatchObject({ ok: false, field: "days" });
  });

  it("aynı platformda iki saat arası ≥ 30 dk, gece yarısı dahil", () => {
    expect(v({ platform: "youtube", days: ALL, slots: ["10:00", "10:29"] })).toMatchObject({ ok: false });
    expect(v({ platform: "youtube", days: ALL, slots: ["10:00", "10:30"] })).toMatchObject({ ok: true });
    expect(v({ platform: "youtube", days: ALL, slots: ["23:50", "00:10"] })).toMatchObject({ ok: false });
  });

  it("YouTube saat sayısı kota sınırıyla kısıtlı", () => {
    const res = validatePlatformSchedule(
      { platform: "youtube", days: ALL, slots: ["08:00", "10:00", "12:00"] },
      { youtube: 2, tiktok: 6 }
    );
    expect(res).toMatchObject({ ok: false, field: "slots", error: expect.stringContaining("YouTube") });
  });
});
