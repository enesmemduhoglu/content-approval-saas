import type { Metadata } from "next";

/**
 * Kullanım şartları — herkese açık, oturum istemez.
 *
 * Neden var: TikTok geliştirici uygulaması kayıtta bir Terms of Service URL'si
 * istiyor (V13d, K37); Google'ın OAuth doğrulaması da ana sayfadan ya da
 * gizlilik sayfasından şartlara ulaşılabilmesini arıyor. İnceleyiciler metni
 * İngilizce okuyacağı için İngilizce bölüm özet değil, Türkçenin tam karşılığı.
 *
 * Metin ürünün gerçek davranışını anlatıyor: TikTok'a video TASLAK olarak
 * gider ve müşteri kendi uygulamasından yayınlar (doğrudan yayın, TikTok'un
 * paylaşım başına rıza kuralı yüzünden kapsam dışı). Bu değişirse — ya da
 * gizlilik sayfasıyla çelişirse — burası da güncellenmeli.
 */

export const metadata: Metadata = {
  title: "Kullanım Şartları · İçerik Onay",
  description: "İçerik Onay web uygulamasının kullanım şartları",
};

const ILETISIM_EPOSTA = "enesmemduhoglu0@gmail.com";
const GUNCELLEME_TARIHI = "8 Aralık 2026";

// Bağlanan platformların kendi şartları; kullanıcı onları da kabul etmiş olur.
const INSTAGRAM_SARTLARI = "https://help.instagram.com/581066165581870";
const YOUTUBE_SARTLARI = "https://www.youtube.com/t/terms";
const TIKTOK_SARTLARI = "https://www.tiktok.com/legal/page/global/terms-of-service/en";

export default function KullanimSartlariPage() {
  return (
    <main className="legal">
      <h1>Kullanım Şartları</h1>
      <p className="legal-meta">Son güncelleme: {GUNCELLEME_TARIHI}</p>

      <p>
        Bu şartlar <strong>İçerik Onay</strong> web uygulamasının (
        <code>portal.enesmemduhoglu.tech</code>) kullanımını düzenler. Uygulamayı kullanarak bu
        şartları kabul etmiş olursunuz. Verilerinizi nasıl işlediğimiz{" "}
        <a href="/gizlilik">Gizlilik Politikası</a>&apos;nda anlatılır.
      </p>

      <h2>Hizmet</h2>
      <p>
        İçerik Onay, içerik üreticilerinin ve onlarla çalışan ajansların kısa videolarını ve
        görsellerini hazırlamasına, onaylamasına ve zamanlamasına yardım eder. Kullanıcı
        hesaplarını bağladığında uygulama, kullanıcının seçtiği gün ve saatlerde:
      </p>
      <ul>
        <li>içeriği kullanıcının Instagram işletme hesabında yayınlar;</li>
        <li>videoları kullanıcının YouTube kanalına Shorts olarak yükler;</li>
        <li>
          videoları kullanıcının TikTok hesabının gelen kutusuna <strong>taslak</strong> olarak
          gönderir. TikTok&apos;ta yayınlama kararı ve ayarları (gizlilik, yorumlar, açıklama)
          kullanıcınındır; video, kullanıcı TikTok uygulamasında yayınlamadıkça kimseye görünmez.
        </li>
      </ul>
      <p>
        Uygulama yüklenen videolar için yapay zekâ ile açıklama metni ve başlık önerir. Öneriler
        yayından önce kullanıcı tarafından düzenlenebilir; yayınlanan metnin sorumluluğu
        kullanıcıdadır.
      </p>

      <h2>Hesaplar</h2>
      <p>
        Ajans ekibi Google hesabıyla, müşteriler e-posta ile gönderilen giriş koduyla oturum açar.
        Hesabınızın güvenliğinden ve hesabınızla yapılan işlemlerden siz sorumlusunuz. Bağladığınız
        Instagram, YouTube ve TikTok hesaplarının sahibi olmalı ya da onlar adına işlem yapmaya
        yetkili olmalısınız.
      </p>

      <h2>İçeriğiniz</h2>
      <p>
        Yüklediğiniz içeriğin bütün hakları sizde kalır. Bize yalnızca hizmeti sunmak için gereken
        izni verirsiniz: içeriği saklamak, işlemek (ör. YouTube için dikey biçime çevirmek) ve
        sizin seçtiğiniz hesaplara göndermek. İçeriğinizi başka bir amaçla kullanmayız.
      </p>
      <p>
        Yüklediğiniz içeriğin hukuka ve bağlı platformların kurallarına uygun olmasından, içindeki
        müzik, görüntü ve metinler için gerekli haklara sahip olmaktan siz sorumlusunuz.
      </p>

      <h2>Bağlı platformlar</h2>
      <p>
        Bir platformu bağladığınızda o platformun şartları da geçerli olur:{" "}
        <a href={INSTAGRAM_SARTLARI}>Instagram Kullanım Koşulları</a>,{" "}
        <a href={YOUTUBE_SARTLARI}>YouTube Hizmet Şartları</a> ve{" "}
        <a href={TIKTOK_SARTLARI}>TikTok Hizmet Şartları</a>. Platformların kararları (ör. bir
        videonun kaldırılması, hesap kısıtlaması, API sınırları) bizim denetimimizde değildir.
        Bağlantıyı istediğiniz an portalda <em>Ayarlar → Platformlar</em> bölümünden
        kesebilirsiniz.
      </p>

      <h2>Kabul edilemez kullanım</h2>
      <ul>
        <li>hukuka aykırı, başkasının haklarını ihlal eden ya da yanıltıcı içerik yüklemek;</li>
        <li>spam, sahte etkileşim ya da platform kurallarını aşmaya yönelik toplu paylaşım;</li>
        <li>uygulamanın güvenliğini sınamak, başka kullanıcıların verisine erişmeye çalışmak.</li>
      </ul>
      <p>Bu durumlarda hesabı askıya alabilir ya da kapatabiliriz.</p>

      <h2>Hizmetin sürekliliği</h2>
      <p>
        Hizmeti olduğu gibi sunarız. Kesintisiz çalışacağını, her paylaşımın planlanan saatte
        gerçekleşeceğini ya da bağlı platformların her içeriği kabul edeceğini garanti etmeyiz.
        Yüklenen video dosyaları yayından bir süre sonra otomatik silinir; özgün kopyalarınızı
        kendiniz saklayın.
      </p>

      <h2>Sorumluluğun sınırı</h2>
      <p>
        Yasaların izin verdiği ölçüde, hizmetin kullanılmasından ya da kullanılamamasından doğan
        dolaylı zararlardan (erişim, gelir ya da veri kaybı dahil) sorumlu değiliz.
      </p>

      <h2>Sona erme</h2>
      <p>
        Hizmeti kullanmayı istediğiniz an bırakabilirsiniz; verilerinizin silinmesi için{" "}
        <a href="/gizlilik">Gizlilik Politikası</a>&apos;ndaki yolu izleyin.
      </p>

      <h2>Değişiklikler ve geçerli hukuk</h2>
      <p>
        Bu şartları güncelleyebiliriz; güncel metin her zaman bu sayfadadır ve tarihi yukarıda
        yazar. Şartlar Türkiye Cumhuriyeti hukukuna tabidir.
      </p>

      <h2>İletişim</h2>
      <p>
        Sorularınız için: <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a>
      </p>

      <hr />

      <section lang="en">
        <h2>Terms of Service (English)</h2>
        <p>
          These terms govern the use of the <strong>İçerik Onay</strong> web app (
          <code>portal.enesmemduhoglu.tech</code>). By using the app you agree to them. How we handle
          your data is described in the <a href="/gizlilik">Privacy Policy</a>.
        </p>
        <p>
          <strong>The service.</strong> İçerik Onay helps creators and the agencies they work with
          prepare, approve and schedule short videos and images. When you connect your accounts, the
          app, on the days and at the times you choose: publishes content to your Instagram business
          account; uploads videos to your YouTube channel as Shorts; and sends videos to your TikTok
          account&apos;s inbox <strong>as drafts</strong>. Publishing on TikTok, and its settings
          (privacy, comments, caption), remain your decision; a draft is not visible to anyone until
          you post it in the TikTok app. The app suggests AI-generated captions and titles, which you
          can edit before publishing; you are responsible for what is published.
        </p>
        <p>
          <strong>Accounts.</strong> Agency members sign in with Google; clients sign in with a code
          sent by email. You are responsible for your account&apos;s security. You must own, or be
          authorized to act for, the Instagram, YouTube and TikTok accounts you connect.
        </p>
        <p>
          <strong>Your content.</strong> You keep all rights to the content you upload. You grant us
          only the permission needed to provide the service: to store it, process it (for example,
          convert it to a vertical format for YouTube) and send it to the accounts you choose. We do
          not use it for any other purpose. You are responsible for making sure your content is
          lawful, follows the connected platforms&apos; rules, and that you hold the rights to any
          music, footage and text in it.
        </p>
        <p>
          <strong>Connected platforms.</strong> When you connect a platform, its terms also apply:{" "}
          <a href={INSTAGRAM_SARTLARI}>Instagram Terms of Use</a>,{" "}
          <a href={YOUTUBE_SARTLARI}>YouTube Terms of Service</a> and{" "}
          <a href={TIKTOK_SARTLARI}>TikTok Terms of Service</a>. Decisions by those platforms (such as
          removing a video, restricting an account or API limits) are outside our control. You can
          disconnect at any time in the portal under <em>Settings → Platforms</em>.
        </p>
        <p>
          <strong>Acceptable use.</strong> Do not upload unlawful, infringing or misleading content;
          do not use the app for spam, fake engagement or bulk posting meant to get around platform
          rules; do not probe the app&apos;s security or try to access other users&apos; data. We may
          suspend or close accounts that do.
        </p>
        <p>
          <strong>Availability and liability.</strong> The service is provided as is. We do not
          guarantee uninterrupted operation, that every post happens at its scheduled time, or that
          connected platforms will accept every piece of content. Uploaded video files are deleted
          automatically some time after publishing; keep your own originals. To the extent permitted
          by law, we are not liable for indirect damages (including loss of access, revenue or data)
          arising from use of, or inability to use, the service.
        </p>
        <p>
          <strong>Termination, changes and governing law.</strong> You may stop using the service at
          any time; to have your data deleted, follow the steps in the Privacy Policy. We may update
          these terms; the current version is always on this page with its date above. These terms
          are governed by the laws of the Republic of Türkiye.
        </p>
        <p>
          <strong>Contact:</strong> <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a>
        </p>
      </section>
    </main>
  );
}
