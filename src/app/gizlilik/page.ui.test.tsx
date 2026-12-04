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
    const links = screen.getAllByRole("link", { name: "furkanteacherbusiness@gmail.com" });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0].getAttribute("href")).toBe("mailto:furkanteacherbusiness@gmail.com");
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
});
