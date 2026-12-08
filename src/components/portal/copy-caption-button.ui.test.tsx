// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CopyCaptionButton } from "./copy-caption-button";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CAPTION = "\"Sana imreniyorum.\" → I admire you.\n#ingilizce";

// TikTok taslağı açıklamasız geliyor; müşteri metni buradan alıyor.
describe("CopyCaptionButton", () => {
  it("panoya caption'ın tamamını yazar ve ne yapılacağını söyler", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<CopyCaptionButton caption={CAPTION} />);
    fireEvent.click(screen.getByRole("button", { name: "Açıklamayı kopyala" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Açıklama kopyalandı" })).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(CAPTION);
    expect(screen.getByRole("status").textContent).toContain("yapıştır");
  });

  // Sessizce "kopyalandı" demek müşteriyi boş açıklamayla paylaşmaya götürürdü.
  it("pano yoksa metni elle kopyalanacak alanda gösterir", async () => {
    vi.stubGlobal("navigator", {});
    render(<CopyCaptionButton caption={CAPTION} />);
    fireEvent.click(screen.getByRole("button", { name: "Açıklamayı kopyala" }));
    const area = await screen.findByLabelText("TikTok açıklaması");
    expect((area as HTMLTextAreaElement).value).toBe(CAPTION);
    expect(screen.queryByRole("button", { name: "Açıklama kopyalandı" })).toBeNull();
  });
});
