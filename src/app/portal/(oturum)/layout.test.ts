import { beforeEach, describe, expect, it, vi } from "vitest";

const getClientSession = vi.fn();
vi.mock("@/lib/client-auth", () => ({ getClientSession: () => getClientSession() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

import PortalSessionLayout from "./layout";

// Bu düzen `loading.tsx` sınırının DIŞINDA: yönlendirme burada atılırsa Next
// hiçbir şey göndermeden gerçek bir 307 döner. Sayfanın içinde kalsaydı
// yükleniyor iskeleti gönderilmiş olurdu ve iPhone ana ekran uygulaması akış
// içi yönlendirmede siyah ekranda kalıyordu (2026-12-07).
describe("oturumlu portal düzeni", () => {
  beforeEach(() => getClientSession.mockReset());

  it("oturum yoksa giriş ekranına yönlendirir", async () => {
    getClientSession.mockResolvedValue(null);
    await expect(PortalSessionLayout({ children: "x" })).rejects.toThrow("REDIRECT:/portal/giris");
  });

  it("oturum varsa sayfayı olduğu gibi çizer", async () => {
    getClientSession.mockResolvedValue({ clientId: "c1", clientUserId: "u1" });
    await expect(PortalSessionLayout({ children: "sayfa" })).resolves.toBe("sayfa");
  });
});
