import type { NextConfig } from "next";
import { eskiAdresYonlendirmeleri } from "./src/lib/eski-adres";

/**
 * Güvenlik başlıkları.
 *
 * Buradaki asıl mesele `frame-ancestors 'none'`: onay sayfası (`/approve/[token]`)
 * giriş gerektirmiyor ve Instagram bağlı müşteride "Onayla" butonu doğrudan
 * YAYIN tetikliyor. Başlık yokken sayfa iframe'lenebiliyordu, yani clickjacking
 * ile atılan tek bir tık içeriği canlıya alabilirdi — geri alınamayan bir işlem.
 * Bu yüzden kapı tüm site için kapatılıyor; uygulamanın hiçbir sayfası
 * gömülmek üzere tasarlanmadı.
 *
 * `Referrer-Policy` ikinci sırada ama önemli: approval token'ı URL'in kendisinde
 * duruyor ve varsayılan davranışta dış bir host'a gidildiğinde `Referer`
 * başlığıyla sızabilirdi. Sayfa içindeki dış linkler zaten `rel="noreferrer"`
 * taşıyor; bu, o korumanın site geneli varsayılanı.
 */

// CSP'de bilinçli gevşek bırakılan iki yön — sebepleri:
//
// • `'unsafe-inline'` (script): Next.js App Router hidrasyon verisini inline
//   script olarak gömüyor. Nonce'a geçmek `middleware.ts` eklemeyi ve her
//   isteği oradan geçirmeyi gerektirir; bu projede middleware hiç yok ve
//   sırf bunun için eklemek yeni bir hata yüzeyi açar. 'unsafe-inline' inline
//   script'e izin verse de DIŞ origin'den script yüklenmesini yine engeller.
//
// • `img-src ... https:`: post görselleri Vercel Blob'dan, makine API'siyle
//   gelenler `raw.githubusercontent.com`'dan, yerelde ise `/uploads`'tan
//   geliyor. Host'u daraltmak, Blob store adı değiştiğinde ya da
//   `ALLOWED_IMAGE_URL_HOSTS`'a yeni host eklendiğinde onay sayfasındaki
//   görseli SESSİZCE kırar — ürünün tam kalbi. Sunucu tarafında zaten bir
//   allowlist var (`validation.ts`), bu yüzden burada https: yeterli kabul
//   edildi; `http:` ve `data:` dışı şemalar yine kapalı.
//
// • `media-src ... https:`: Reel videosu Vercel Blob'dan geliyor. AYRI bir
//   direktif olmak ZORUNDA — tarayıcı `<video>` için `img-src`'ye bakmaz,
//   `media-src` tanımsızsa `default-src 'self'`e düşer. Bu satır unutulduğunda
//   hata sessiz: element kontrolleriyle çizilir, oynat tuşu hiçbir şey yapmaz.
// Next.js'in DEV sunucusu HMR ve source map'ler için `eval()` kullanır. Bu izin
// olmadan istemci JS'i hiç çalışmaz: sayfa sunucudan render olmuş görünür ama
// hidrasyon sessizce ölür — butonlar tıklanır, hiçbir şey olmaz. (Tam olarak bu
// yaşandı: CSP eklendiğinde e2e testlerinin üçü "Yeni Müşteri'ye tıkladım, form
// açılmadı" diye düştü.) Production build'de eval kullanılmaz, orada verilmez.
const DEV_SCRIPT_SRC = process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'";

const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${DEV_SCRIPT_SRC}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  // Reel videosu (Blob). 2026-08-29'da F14'ün ilk canlı denemesinde bu satır
  // yoktu: <video> çizildi, oynatma olmadı, tek iz konsoldaki "Refused to load
  // media" satırıydı — telefondan bakan müşteri onu göremez.
  //
  // `blob:` müşteri portalı için (V3): yükleme ekranı seçilen dosyayı
  // `URL.createObjectURL` ile bir <video>'ya verip 6 kareyi canvas'a çiziyor.
  // Bu satırda yoksa kare çıkarma sessizce hiçbir kare üretmez. Portal
  // oynatıcısı R2 imzalı URL'ini kullanır; o zaten `https:` kapsamında
  // (img-src'deki kapak kareleri de öyle), ayrıca host yazmaya gerek yok.
  "media-src 'self' https: blob:",
  "font-src 'self' data:",
  // R2: portal videoyu ve kareleri TARAYICIDAN doğrudan bucket'a PUT ediyor
  // (Vercel'in 4.5 MB gövde sınırı yüzünden sunucudan geçemez). XHR/fetch
  // `connect-src`'ye tabi; host yazılmazsa yükleme "Refused to connect" ile
  // düşer ve ilerleme çubuğu %0'da kalır. İmzalı URL'in host'u
  // `<account>.r2.cloudflarestorage.com` (bkz. storage-r2.ts) — joker hesap
  // kimliğini config'e gömmemek için.
  "connect-src 'self' https://*.r2.cloudflarestorage.com",
  // `accounts.google.com` BURADA OLMAK ZORUNDA — yoksa panele giriş yapılamaz.
  // Giriş akışı: "Giriş yap" → `/api/auth/signin` → o sayfadaki form
  // `POST /api/auth/signin/google` (same-origin) → NextAuth 302 ile
  // `accounts.google.com`'a yollar. Tarayıcılar `form-action`'ı form
  // gönderiminin YÖNLENDİRMELERİNE de uyguluyor, yani sadece 'self' yazmak o
  // 302'yi sessizce düşürüyor: buton tıklanıyor, hiçbir şey olmuyor, sayfa
  // yerinde kalıyor. Tek iz konsoldaki "Refused to send form data" satırı —
  // telefondan bakan kullanıcı onu da göremiyor. (17.08'de güvenlik başlıkları
  // eklendiğinde tam olarak bu yaşandı; giriş bir gün boyunca kapalı kaldı.)
  // Buradaki host yalnızca OAuth'un BAŞLANGIÇ adresi; Google'ın geri dönüşü
  // normal bir GET redirect olduğu için `form-action` kapsamına girmiyor.
  "form-action 'self' https://accounts.google.com",
  // V7a — portal service worker'ı (`/sw.js`) ve manifest'i
  // (`/portal/manifest.webmanifest`) aynı kaynaktan. İkisi tanımsızken de
  // `script-src`/`default-src 'self'`e düşüp çalışırdı; açıkça yazılmasının
  // sebebi sınırı sabitlemek: `script-src`'ye bir gün `blob:` ya da bir CDN
  // eklenirse worker'lar o yoldan yüklenebilir hâle GELMESİN. `blob:` worker,
  // sayfaya sızmış bir script'in dosya barındırmadan arka planda kod
  // çalıştırmasının en kısa yolu — portalda worker kullanan tek şey SW ve o
  // `/sw.js`'ten geliyor, yani `blob:` burada bilerek yok.
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  // `frame-ancestors`'ın eski tarayıcılardaki karşılığı — ikisi birlikte durur.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Uygulama bu üçünü hiç kullanmıyor; kapalı olduklarını açıkça söyle.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // `preload` BİLEREK yok: preload listesine girmek geri alınması zor bir
  // taahhüt ve alan adı kararı (`enesmemduhoglu.tech` şu an yalnızca e-posta
  // için kullanılıyor). max-age + includeSubDomains koruma için yeterli.
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Build anında okunur: APP_URL değişince redeploy şart (zaten öyle).
  async redirects() {
    return eskiAdresYonlendirmeleri(process.env.APP_URL);
  },
  experimental: {
    // İstemci yönlendirici önbelleği: dinamik bir sayfaya 30 sn içinde yeniden
    // gidilirse (portalın alt sekmeleri arasında gidip gelmek) sunucu turu
    // yapılmaz. Varsayılan 0: her sekme dokunuşu Türkiye'den ~350 ms'lik bir
    // tur demekti (2026-09-28 analizi). Veri tazeliği değişmiyor: her mutasyon
    // `router.refresh()` çağırıyor ve o önbelleği tamamen temizliyor.
    staleTimes: { dynamic: 30 },
  },
  // YouTube'a gitmeden önce kare videoyu 9:16'ya çeviren ffmpeg ikili dosyası
  // (video-vertical.ts). Paket paketlenmez: yolu `__dirname`den hesaplıyor,
  // webpack'e girerse yol bozulur ve ikili bulunamaz. İkili dosya da yalnızca
  // yükleme işçisinin fonksiyonuna konur (~80 MB; diğer fonksiyonlar şişmesin).
  serverExternalPackages: ["ffmpeg-static"],
  // Anahtar bir glob: "[id]" karakter sınıfı sayılıp eşleşmiyordu, "**" şart.
  outputFileTracingIncludes: {
    "/api/platform/upload/**": ["./node_modules/ffmpeg-static/ffmpeg*"],
  },
};

export default nextConfig;
