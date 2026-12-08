// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import KullanimSartlariPage from "./page";

afterEach(cleanup);

// TikTok uygulama kaydı bu sayfanın URL'sini istiyor; inceleyicinin aradığı
// şeyler İngilizce metin, bağlanan platformların şartları, iletişim adresi ve
// gizlilik politikasına bağlantı. Biri kaybolursa başvuru geri dönebilir.
describe("kullanım şartları sayfası", () => {
  it("Türkçe ve İngilizce başlıklarla çizilir", () => {
    render(<KullanimSartlariPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Kullanım Şartları" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Terms of Service (English)" })).toBeTruthy();
  });

  it("üç platformun şartlarına ve gizlilik politikasına bağlantı verir", () => {
    render(<KullanimSartlariPage />);
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toContain("https://www.tiktok.com/legal/page/global/terms-of-service/en");
    expect(hrefs).toContain("https://www.youtube.com/t/terms");
    expect(hrefs).toContain("https://help.instagram.com/581066165581870");
    expect(hrefs).toContain("/gizlilik");
  });

  // Ürünün TikTok'a doğrudan yayın yapmadığı sözü V13d'nin taslak modunu
  // bağlıyor; iki dilde de açıkça yazılı kalmalı.
  it("TikTok'a taslak olarak gönderildiğini iki dilde söyler", () => {
    render(<KullanimSartlariPage />);
    expect(screen.getByText("taslak")).toBeTruthy();
    expect(screen.getByText("as drafts")).toBeTruthy();
  });

  it("iletişim adresini mailto bağlantısıyla gösterir", () => {
    render(<KullanimSartlariPage />);
    const links = screen.getAllByRole("link", { name: "enesmemduhoglu0@gmail.com" });
    expect(links[0].getAttribute("href")).toBe("mailto:enesmemduhoglu0@gmail.com");
  });
});
