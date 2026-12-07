import { requirePortalSession } from "@/lib/portal-page";

/**
 * Oturum isteyen portal sayfalarının ortak kapısı (route grubu; URL'ler
 * değişmedi: `/portal`, `/portal/yukle`…). Giriş ve çevrimdışı sayfaları bu
 * grubun DIŞINDA.
 *
 * Neden burada: kontrol önceden yalnızca sayfaların içindeydi, yani
 * `loading.tsx` iskeleti telefona GÖNDERİLDİKTEN sonra. Oturum düşmüşse giriş
 * ekranına yönlendirme yanıtın ortasından, sayfa içi bir talimat olarak
 * gidiyordu. Safari bunu uyguluyor; iPhone'da ana ekrandaki uygulama
 * uygulamadı ve siyah ekranda kaldı (2026-12-07: kullanıcı Safari'den girene
 * kadar açılmadı). Bu düzen `loading.tsx` sınırının DIŞINDA çizilir: oturum
 * yoksa hiçbir şey gönderilmeden gerçek bir HTTP yönlendirmesi (307) döner.
 *
 * Sayfalardaki `requirePortalSession` çağrıları yerinde kalıyor: oturumu
 * kullanıyorlar ve kendi başına sınanabilir olmaları sürüyor.
 */
export default async function PortalSessionLayout({ children }: { children: React.ReactNode }) {
  await requirePortalSession();
  return children;
}
