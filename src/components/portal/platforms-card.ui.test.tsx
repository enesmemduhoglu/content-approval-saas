// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import { PlatformsCard } from "./platforms-card";
import type { PlatformView } from "@/lib/portal-platforms";

const youtube = (over: Partial<PlatformView> = {}): PlatformView => ({
  platform: "youtube",
  label: "YouTube",
  configured: true,
  connectable: true,
  status: null,
  displayName: null,
  days: [1, 2, 3, 4, 5, 6, 7],
  slots: [],
  maxSlots: 6,
  ...over,
});
const tiktok: PlatformView = { ...youtube(), platform: "tiktok", label: "TikTok", configured: false, connectable: false };

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PlatformsCard", () => {
  it("bağlı değilken bağla düğmesi; TikTok yakında", () => {
    render(<PlatformsCard initial={[youtube(), tiktok]} notice={null} />);
    expect(screen.getByRole("button", { name: "YouTube'u bağla" })).toBeTruthy();
    expect(screen.getByText("Yakında")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /TikTok/ })).toBeNull();
  });

  it("bağla: bağlama ucunu POST'lar", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "YouTube bağlantısı henüz açılmadı" }), { status: 503 }));
    render(<PlatformsCard initial={[youtube()]} notice={null} />);
    fireEvent.click(screen.getByRole("button", { name: "YouTube'u bağla" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("henüz açılmadı"));
    expect(fetchMock).toHaveBeenCalledWith("/api/portal/channels/youtube/connect", { method: "POST" });
  });

  it("kopmuş bağlantı yeniden bağla der", () => {
    render(<PlatformsCard initial={[youtube({ status: "revoked" })]} notice={null} />);
    expect(screen.getByText("Bağlantı koptu")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yeniden bağla" })).toBeTruthy();
  });

  it("bağlıyken günleri ve saatleri PUT'lar; aç/kapa anahtarı yok", async () => {
    const saved = youtube({ status: "connected", displayName: "Kanal", days: [1, 2, 3, 4, 5], slots: ["10:00", "12:00"] });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ platforms: [saved] }), { status: 200 }));
    render(<PlatformsCard initial={[youtube({ status: "connected", displayName: "Kanal", slots: ["10:00"] })]} notice={null} />);
    expect(screen.getByText("Bağlı · Kanal")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hafta içi" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Saat ekle" }));
    fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
    await waitFor(() => expect(screen.getByText("Kaydedildi.")).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/portal/platforms");
    expect(JSON.parse(init.body)).toEqual({ platform: "youtube", days: [1, 2, 3, 4, 5], slots: ["10:00", "12:00"] });
  });

  it("tüm günler kaldırılınca 'Gün seçilmedi' der ve boş gün listesini gönderir", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ platforms: [youtube({ status: "connected", days: [], slots: ["10:00"] })] }), { status: 200 })
    );
    render(<PlatformsCard initial={[youtube({ status: "connected", days: [6], slots: ["10:00"] })]} notice={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Cumartesi" }));
    expect(screen.getByText("Gün seçilmedi")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
    await waitFor(() => expect(screen.getByText("Kaydedildi.")).toBeTruthy());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).days).toEqual([]);
  });

  it("dönüş sonucu üstte söylenir", () => {
    render(<PlatformsCard initial={[youtube()]} notice="bagli" />);
    expect(screen.getByRole("status").textContent).toContain("bağlandı");
  });

  // V13d — TikTok bağlanabilir; taslak modu ve 5 taslak sınırı kartta söylenir.
  it("TikTok yapılandırılmışsa bağla düğmesi ve taslak açıklaması", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "x" }), { status: 503 }));
    render(<PlatformsCard initial={[{ ...tiktok, configured: true, connectable: true }]} notice={null} />);
    expect(screen.getByText(/gelen kutuna taslak olarak gider/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "TikTok'u bağla" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/portal/channels/tiktok/connect", { method: "POST" }));
  });

  it("bağlı TikTok: 5 taslak sınırını anlatır", () => {
    render(
      <PlatformsCard
        initial={[{ ...tiktok, configured: true, connectable: true, status: "connected", displayName: "furkan", maxSlots: 5 }]}
        notice={null}
      />
    );
    expect(screen.getByText("Bağlı · furkan")).toBeTruthy();
    expect(screen.getByText(/en fazla 5 taslağa/)).toBeTruthy();
  });

  it("TikTok dönüşünün sonucu TikTok diliyle; izin kapatılmışsa ne yapılacağını söyler", () => {
    render(<PlatformsCard initial={[tiktok]} notice="izin" noticePlatform="tiktok" />);
    expect(screen.getByRole("status").textContent).toContain("video yükleme");
  });
});
