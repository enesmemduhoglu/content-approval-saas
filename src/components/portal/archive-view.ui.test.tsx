// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import { ArchiveView, archiveRoomText } from "./archive-view";
import { YoutubeTitleField } from "./youtube-title-field";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ArchiveView", () => {
  it("boş arşivde açıklama ve yükleme bağlantısı; sayaç yok", () => {
    render(<ArchiveView counts={{ total: 0, youtube: 0, tiktok: 0 }} room={archiveRoomText(64)} cards={[]} />);
    expect(screen.getByText(/eski videoları buraya yükle/)).toBeTruthy();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByRole("link", { name: /Arşive yükle/ }).getAttribute("href")).toBe("/portal/yukle?hedef=arsiv");
    expect(screen.getByText(/yaklaşık 64 video daha sığar/)).toBeTruthy();
  });

  it("platform sayaçları ve kartlar yükleme sırasıyla", () => {
    render(
      <ArchiveView
        counts={{ total: 3, youtube: 2, tiktok: 0 }}
        room={archiveRoomText(null)}
        cards={[
          { id: "a1", title: "Phrasal verbs", coverUrl: null, youtube: "5 ara", tiktok: "bekliyor" },
          { id: "a2", title: "Comparatives", coverUrl: null, youtube: "bekliyor", tiktok: "bekliyor" },
        ]}
      />
    );
    const meters = screen.getAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-valuenow"))).toEqual(["2", "0"]);
    expect(screen.getByText("2 / 3")).toBeTruthy();
    const links = screen.getAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/portal/video/"));
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/portal/video/a1", "/portal/video/a2"]);
    expect(screen.getByText(/YouTube · 5 ara/)).toBeTruthy();
    // Depolama okunamadıysa kapasite cümlesi yok.
    expect(screen.queryByText(/video daha sığar/)).toBeNull();
  });
});

describe("YoutubeTitleField", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    refresh.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("türetilen başlık yer tutucu; kayıt PATCH'ler, boş metin null gider", async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    render(<YoutubeTitleField id="v1" initial="Eski" fallback="Make mi do mu?" />);
    const input = screen.getByLabelText("YouTube başlığı") as HTMLInputElement;
    expect(input.placeholder).toBe("Make mi do mu?");
    const save = screen.getByRole("button", { name: "Kaydet" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText("Başlık kaydedildi.")).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/portal/videos/v1");
    expect(JSON.parse(init.body)).toEqual({ youtubeTitle: null });
    expect(refresh).toHaveBeenCalled();
  });

  it("sunucu hatası gösterilir", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: "Video YouTube'a gitti" }, { status: 409 }));
    render(<YoutubeTitleField id="v1" initial={null} fallback="x" />);
    fireEvent.change(screen.getByLabelText("YouTube başlığı"), { target: { value: "Yeni" } });
    fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("YouTube'a gitti"));
  });
});
