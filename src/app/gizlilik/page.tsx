import type { Metadata } from "next";

/**
 * Gizlilik politikası — herkese açık, oturum istemez.
 *
 * Neden var: Meta, uygulamayı "published" duruma almadan önce bir gizlilik
 * politikası URL'si istiyor; Instagram webhook'ları (otomatik cevap) yalnızca
 * yayımlanmış uygulamaya teslim ediliyor. Meta inceleyicisi metni okuyacağı
 * için kısa bir İngilizce özet de var.
 *
 * V13 — YouTube bölümü Google'ın OAuth doğrulaması ve YouTube API denetimi
 * için: inceleyici hangi izinlerin neden alındığını, Google verisinin nasıl
 * saklandığını, "Limited Use" taahhüdünü, YouTube Hizmet Şartları ve Google
 * Gizlilik Politikası bağlantılarını ve iznin nereden geri alınacağını arıyor
 * (YouTube API Hizmetleri Geliştirici Politikaları III.A).
 *
 * V13d — TikTok bölümü TikTok geliştirici uygulamasının incelemesi için,
 * kod henüz yokken yazıldı (başvuru sayfayı istiyor). Taahhütleri V13d'yi
 * bağlıyor: yalnızca `user.info.basic` + `video.upload`, video TASLAK olarak
 * gider, saklanan tek TikTok sırrı şifreli refresh token (access token 2 saat,
 * her yüklemede yenilenir), bağlantıyı kesmek token'ı TikTok'ta da iptal eder.
 *
 * Metin koda bağlı iddialar taşıyor (token şifreli, mesaj metni saklanmıyor,
 * gönderen kimliği yalnızca tekrar cevabı önlemek için). Bu davranışlardan biri
 * değişirse burası da güncellenmeli — eskimiş bir politika, olmayan bir
 * politikadan daha kötü.
 */

export const metadata: Metadata = {
  title: "Gizlilik Politikası · İçerik Onay",
  description: "İçerik Onay ve furi uygulamasının gizlilik politikası",
};

const ILETISIM_EPOSTA = "enesmemduhoglu0@gmail.com";
const GUNCELLEME_TARIHI = "8 Aralık 2026";

// Google'ın doğrulamada aradığı bağlantılar — metin içinde birebir bu adresler.
const YOUTUBE_SARTLARI = "https://www.youtube.com/t/terms";
const GOOGLE_GIZLILIK = "https://policies.google.com/privacy";
const GOOGLE_IZINLER = "https://security.google.com/settings/security/permissions";
const GOOGLE_VERI_POLITIKASI = "https://developers.google.com/terms/api-services-user-data-policy";
const TIKTOK_GIZLILIK = "https://www.tiktok.com/legal/page/global/privacy-policy/en";

export default function GizlilikPage() {
  return (
    <main className="legal">
      <h1>Gizlilik Politikası</h1>
      <p className="legal-meta">Son güncelleme: {GUNCELLEME_TARIHI}</p>

      <p>
        Bu politika, <strong>İçerik Onay</strong> web uygulamasının ve ona bağlı{" "}
        <strong>furi</strong> Meta uygulamasının hangi verileri neden işlediğini anlatır.
        Uygulama, bir İngilizce öğretmeninin Instagram hesabı için içerik hazırlama, onaylama ve
        yayınlama işini yürütür; aynı videoları öğretmenin bağladığı YouTube kanalına Shorts
        olarak yükler, TikTok hesabına taslak olarak gönderir ve Instagram hesabına gelen
        mesajlara otomatik bir karşılama cevabı gönderir. Hizmetin kullanımı{" "}
        <a href="/kullanim-sartlari">Kullanım Şartları</a>&apos;na tabidir.
      </p>

      <h2>Hangi verileri işliyoruz</h2>
      <ul>
        <li>
          <strong>Panel kullanıcıları:</strong> Google ile giriş yapan ekip üyelerinin adı ve
          e-posta adresi.
        </li>
        <li>
          <strong>Müşteriler:</strong> ad, e-posta adresi ve onaya gönderilen içerik (görsel,
          video, açıklama metni).
        </li>
        <li>
          <strong>Bağlı Instagram işletme hesabı:</strong> hesap kimliği ve erişim token&apos;ı.
          Token veritabanında şifreli (AES-256-GCM) saklanır ve yalnızca bu hesap adına içerik
          yayınlamak ve mesajlara cevap vermek için kullanılır.
        </li>
        <li>
          <strong>Hesaba mesaj ya da yorum yazan kişiler:</strong> Meta, bağlı hesaba gelen
          mesaj, hikâye cevabı ve yorum bildirimlerini bize iletir. Bunları yalnızca bir kez
          otomatik cevap göndermek için kullanırız. Aynı kişiye ikinci kez cevap gitmesin diye
          kişinin Instagram&apos;ın bu hesaba özel verdiği kimlik numarasını ve cevabın
          gönderildiği zamanı saklarız. <strong>Mesaj ve yorum metinlerini saklamayız.</strong>
        </li>
      </ul>

      <h2>YouTube ve Google kullanıcı verileri</h2>
      <p>
        Müşteri, portaldan kendi YouTube kanalını bağlarsa uygulama{" "}
        <strong>YouTube API Hizmetleri</strong>&apos;ni kullanır. Kanalı bağlayarak{" "}
        <a href={YOUTUBE_SARTLARI}>YouTube Hizmet Şartları</a>&apos;nı kabul etmiş olursunuz; Google
        verilerinizi <a href={GOOGLE_GIZLILIK}>Google Gizlilik Politikası</a>&apos;na göre işler.
      </p>
      <ul>
        <li>
          <strong>İstenen izinler:</strong> <code>youtube.upload</code> — yalnızca müşterinin
          portala yüklediği videoları, seçtiği gün ve saatlerde onun kanalına yüklemek için;{" "}
          <code>youtube.readonly</code> — yalnızca bağlanan kanalın adını ve kimliğini okuyup
          portalda &quot;Bağlı · kanal adı&quot; olarak göstermek için. Kanaldaki başka videolar,
          yorumlar, izlenme ya da abone verileri okunmaz.
        </li>
        <li>
          <strong>Sakladıklarımız:</strong> Google&apos;ın verdiği yenileme token&apos;ı
          (veritabanında AES-256-GCM ile şifreli), kanalın kimliği ve adı, yüklediğimiz her videonun
          YouTube kimliği ve yükleme durumu. Kısa ömürlü erişim token&apos;ı saklanmaz; her yüklemede
          yeniden alınır.
        </li>
        <li>
          <strong>Kullanım sınırı:</strong> Google API&apos;lerinden alınan bilgilerin kullanımı ve
          başka uygulamalara aktarılması,{" "}
          <a href={GOOGLE_VERI_POLITIKASI}>Google API Hizmetleri Kullanıcı Verileri Politikası</a>
          &apos;na, &quot;Limited Use&quot; (sınırlı kullanım) şartları dahil, uyar. Bu veriler
          yalnızca yukarıdaki iki iş için kullanılır; satılmaz, reklam için kullanılmaz, insanlar
          tarafından okunmaz ve yapay zekâ modellerinin eğitiminde kullanılmaz.
        </li>
        <li>
          <strong>Erişimi geri alma:</strong> portalda <em>Ayarlar → Platformlar → Bağlantıyı
          kes</em> token&apos;ı siler ve Google&apos;daki izni geri alır. İzni istediğiniz an{" "}
          <a href={GOOGLE_IZINLER}>Google hesap izinleri</a> sayfasından da kaldırabilirsiniz.
          Kanalın kimliği ve adı, hangi videonun nereye yüklendiğinin kaydı olarak kalır; silme
          talebinizle (aşağıda) silinir.
        </li>
      </ul>

      <h2>TikTok kullanıcı verileri</h2>
      <p>
        Müşteri, portaldan kendi TikTok hesabını bağlarsa uygulama TikTok&apos;un Login Kit ve
        Content Posting API&apos;sini kullanır. TikTok verilerinizi{" "}
        <a href={TIKTOK_GIZLILIK}>TikTok Gizlilik Politikası</a>&apos;na göre işler.
      </p>
      <ul>
        <li>
          <strong>İstenen izinler:</strong> <code>user.info.basic</code> — yalnızca bağlanan
          hesabın adını ve TikTok&apos;un bu uygulamaya özel verdiği hesap kimliğini (open_id) okuyup
          portalda &quot;Bağlı · hesap adı&quot; olarak göstermek için; <code>video.upload</code> —
          yalnızca müşterinin portala yüklediği videoları, seçtiği gün ve saatlerde TikTok
          hesabının gelen kutusuna <strong>taslak</strong> olarak göndermek için. Taslağı yayınlamak,
          gizlilik ve yorum ayarlarını seçmek müşterinin TikTok uygulamasında verdiği karardır.
          Hesaptaki başka videolar, takipçiler, beğeniler ya da mesajlar okunmaz.
        </li>
        <li>
          <strong>Sakladıklarımız:</strong> TikTok&apos;un verdiği yenileme token&apos;ı (veritabanında
          AES-256-GCM ile şifreli), hesabın open_id&apos;si ve adı, gönderdiğimiz her videonun
          TikTok gönderim kimliği (publish_id) ve durumu. Kısa ömürlü erişim token&apos;ı saklanmaz;
          her gönderimde yeniden alınır.
        </li>
        <li>
          <strong>Kullanım sınırı:</strong> TikTok&apos;tan alınan veriler yalnızca yukarıdaki iki iş
          için kullanılır; satılmaz, reklam için kullanılmaz, başkalarına aktarılmaz ve yapay zekâ
          modellerinin eğitiminde kullanılmaz.
        </li>
        <li>
          <strong>Erişimi geri alma:</strong> portalda <em>Ayarlar → Platformlar → Bağlantıyı
          kes</em> token&apos;ı siler ve TikTok&apos;taki izni geri alır. İzni TikTok uygulamasının
          ayarlarındaki uygulama izinleri bölümünden de kaldırabilirsiniz.
        </li>
      </ul>

      <h2>Verileri kimlerle paylaşıyoruz</h2>
      <p>
        Verileri satmayız, reklam için kullanmayız. Hizmeti çalıştırmak için şu altyapı
        sağlayıcıları verileri bizim adımıza işler: Vercel (barındırma), Neon (veritabanı),
        Cloudflare R2 ve Vercel Blob (medya depolama), Resend (e-posta), Upstash (kuyruk ve hız
        sınırı), Anthropic ve fal.ai (yüklenen videolar için açıklama metni önerisi), Meta
        (Instagram&apos;a yayın ve mesajlaşma), Google (YouTube&apos;a yükleme) ve TikTok
        (TikTok&apos;a taslak gönderimi).
      </p>

      <h2>Ne kadar süre saklıyoruz</h2>
      <p>
        Yayınlanan videoların dosyaları belirli bir süre sonra depolamadan otomatik silinir.
        Otomatik cevap kayıtları özellik kullanıldığı sürece tutulur. Instagram, YouTube ya da
        TikTok bağlantısı kaldırıldığında ilgili token silinir.
      </p>

      <h2>Verilerinizin silinmesi</h2>
      <p>
        Verilerinizin silinmesini istiyorsanız Instagram kullanıcı adınızla birlikte{" "}
        <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a> adresine yazın; kayıtlarınızı
        30 gün içinde sileriz. Uygulamanın Instagram hesabınıza erişimini istediğiniz an
        Instagram&apos;da <em>Ayarlar → Web siteleri ve uygulamalar</em> bölümünden, YouTube
        kanalınıza erişimini <a href={GOOGLE_IZINLER}>Google hesap izinleri</a> sayfasından,
        TikTok hesabınıza erişimini TikTok uygulamasının ayarlarından kaldırabilirsiniz.
      </p>

      <h2>İletişim</h2>
      <p>
        Sorularınız için: <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a>
      </p>

      <hr />

      <section lang="en">
        <h2>Privacy Policy (English summary)</h2>
        <p>
          This app manages content approval and publishing for one Instagram business account and
          sends a single automatic welcome reply to people who message or comment on that account.
          We process: team members&apos; name and email (Google sign-in); clients&apos; name, email
          and submitted content; the connected Instagram account&apos;s ID and access token (stored
          encrypted). For people who message or comment, we store only their Instagram-scoped ID
          and the time we replied, so that each person receives the automatic reply once.{" "}
          <strong>We do not store message or comment text.</strong> We never sell data or use it
          for advertising. Infrastructure providers (Vercel, Neon, Cloudflare R2, Vercel Blob,
          Resend, Upstash, Anthropic, fal.ai, Meta, Google, TikTok) process data on our behalf. Use
          of the service is subject to the <a href="/kullanim-sartlari">Terms of Service</a>.
        </p>
        <p>
          <strong>YouTube and Google user data:</strong> if a client connects their YouTube channel,
          the app uses the <strong>YouTube API Services</strong>. By connecting, you agree to the{" "}
          <a href={YOUTUBE_SARTLARI}>YouTube Terms of Service</a>; Google processes your data under
          the <a href={GOOGLE_GIZLILIK}>Google Privacy Policy</a>. We request{" "}
          <code>youtube.upload</code> only to upload the videos the client submitted, at the days and
          times they choose, to their own channel, and <code>youtube.readonly</code> only to read the
          connected channel&apos;s name and ID to show which channel is connected. We store the
          refresh token (encrypted with AES-256-GCM), the channel ID and name, and the YouTube ID and
          status of each video we upload; access tokens are not stored. The app&apos;s use and
          transfer of information received from Google APIs adheres to the{" "}
          <a href={GOOGLE_VERI_POLITIKASI}>Google API Services User Data Policy</a>, including the
          Limited Use requirements: this data is used only for the two purposes above, is never sold,
          never used for advertising, never read by humans and never used to train AI models.
          Disconnecting in the portal (<em>Settings → Platforms → Disconnect</em>) deletes the token
          and revokes access at Google; you can also revoke access at any time on the{" "}
          <a href={GOOGLE_IZINLER}>Google account permissions</a> page.
        </p>
        <p>
          <strong>TikTok user data:</strong> if a client connects their TikTok account, the app uses
          TikTok&apos;s Login Kit and Content Posting API; TikTok processes your data under the{" "}
          <a href={TIKTOK_GIZLILIK}>TikTok Privacy Policy</a>. We request{" "}
          <code>user.info.basic</code> only to read the connected account&apos;s display name and
          app-specific ID (open_id) to show which account is connected, and{" "}
          <code>video.upload</code> only to send the videos the client submitted, at the days and
          times they choose, to their TikTok inbox <strong>as drafts</strong>. Posting a draft, and
          choosing its privacy and comment settings, is the client&apos;s own decision in the TikTok
          app. We do not read other videos, followers, likes or messages. We store the refresh token
          (encrypted with AES-256-GCM), the open_id and display name, and the publish_id and status of
          each video we send; access tokens are not stored. This data is used only for the two
          purposes above, is never sold, never used for advertising, never shared with third parties
          and never used to train AI models. Disconnecting in the portal (
          <em>Settings → Platforms → Disconnect</em>) deletes the token and revokes access at TikTok;
          you can also remove the app&apos;s access in the TikTok app&apos;s settings.
        </p>
        <p>
          <strong>Data deletion:</strong> email{" "}
          <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a> with your Instagram username
          and we will delete your records within 30 days. You can also remove the app&apos;s access
          at any time in Instagram under <em>Settings → Websites and apps</em>, to your YouTube
          channel on the <a href={GOOGLE_IZINLER}>Google account permissions</a> page, and to your
          TikTok account in the TikTok app&apos;s settings.
        </p>
      </section>
    </main>
  );
}
