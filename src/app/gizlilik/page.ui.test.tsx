// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import GizlilikPage from "./page";

afterEach(cleanup);

// Meta, uygulamayı yayımlamadan önce bu sayfanın URL'sini istiyor; inceleyicinin
// aradığı iki şey iletişim adresi ve veri silme yolu. İkisi kaybolursa yayın
// başvurusu geri dönebilir.
describe("gizlilik sayfası", () => {
  it("iletişim adresini mailto bağlantısıyla gösterir", () => {
    render(<GizlilikPage />);
    const links = screen.getAllByRole("link", { name: "enesmemduhoglu0@gmail.com" });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0].getAttribute("href")).toBe("mailto:enesmemduhoglu0@gmail.com");
  });

  it("veri silme yolunu Türkçe ve İngilizce anlatır", () => {
    render(<GizlilikPage />);
    expect(screen.getByRole("heading", { name: "Verilerinizin silinmesi" })).toBeTruthy();
    expect(screen.getByText(/Data deletion:/)).toBeTruthy();
  });

  it("mesaj metninin saklanmadığını açıkça söyler", () => {
    render(<GizlilikPage />);
    expect(screen.getByText("Mesaj ve yorum metinlerini saklamayız.")).toBeTruthy();
    expect(screen.getByText("We do not store message or comment text.")).toBeTruthy();
  });

  // Google OAuth doğrulaması ve YouTube API denetimi bu bağlantıları ve
  // "Limited Use" taahhüdünü arıyor; kaybolurlarsa başvuru geri döner.
  it("YouTube bölümü: şartlar, Google gizlilik, izin geri alma ve Limited Use bağlantıları", () => {
    render(<GizlilikPage />);
    expect(screen.getByRole("heading", { name: "YouTube ve Google kullanıcı verileri" })).toBeTruthy();
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toContain("https://www.youtube.com/t/terms");
    expect(hrefs).toContain("https://policies.google.com/privacy");
    expect(hrefs).toContain("https://security.google.com/settings/security/permissions");
    expect(hrefs).toContain("https://developers.google.com/terms/api-services-user-data-policy");
    expect(screen.getAllByText(/Limited Use/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("youtube.upload").length).toBe(2);
  });
});
