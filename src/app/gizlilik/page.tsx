import type { Metadata } from "next";

/**
 * Gizlilik politikası — herkese açık, oturum istemez.
 *
 * Neden var: Meta, uygulamayı "published" duruma almadan önce bir gizlilik
 * politikası URL'si istiyor; Instagram webhook'ları (otomatik cevap) yalnızca
 * yayımlanmış uygulamaya teslim ediliyor. Meta inceleyicisi metni okuyacağı
 * için kısa bir İngilizce özet de var.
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

const ILETISIM_EPOSTA = "furkanteacherbusiness@gmail.com";
const GUNCELLEME_TARIHI = "4 Aralık 2026";

export default function GizlilikPage() {
  return (
    <main className="legal">
      <h1>Gizlilik Politikası</h1>
      <p className="legal-meta">Son güncelleme: {GUNCELLEME_TARIHI}</p>

      <p>
        Bu politika, <strong>İçerik Onay</strong> web uygulamasının ve ona bağlı{" "}
        <strong>furi</strong> Meta uygulamasının hangi verileri neden işlediğini anlatır.
        Uygulama, bir İngilizce öğretmeninin Instagram hesabı için içerik hazırlama, onaylama ve
        yayınlama işini yürütür; aynı hesaba gelen mesajlara otomatik bir karşılama cevabı
        gönderir.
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

      <h2>Verileri kimlerle paylaşıyoruz</h2>
      <p>
        Verileri satmayız, reklam için kullanmayız. Hizmeti çalıştırmak için şu altyapı
        sağlayıcıları verileri bizim adımıza işler: Vercel (barındırma), Neon (veritabanı),
        Cloudflare R2 ve Vercel Blob (medya depolama), Resend (e-posta), Upstash (kuyruk ve hız
        sınırı), Anthropic ve fal.ai (yüklenen videolar için açıklama metni önerisi) ve Meta
        (Instagram&apos;a yayın ve mesajlaşma).
      </p>

      <h2>Ne kadar süre saklıyoruz</h2>
      <p>
        Yayınlanan videoların dosyaları belirli bir süre sonra depolamadan otomatik silinir.
        Otomatik cevap kayıtları özellik kullanıldığı sürece tutulur. Instagram bağlantısı
        kaldırıldığında erişim token&apos;ı silinir.
      </p>

      <h2>Verilerinizin silinmesi</h2>
      <p>
        Verilerinizin silinmesini istiyorsanız Instagram kullanıcı adınızla birlikte{" "}
        <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a> adresine yazın; kayıtlarınızı
        30 gün içinde sileriz. Uygulamanın Instagram hesabınıza erişimini istediğiniz an
        Instagram&apos;da <em>Ayarlar → Web siteleri ve uygulamalar</em> bölümünden
        kaldırabilirsiniz.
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
          Resend, Upstash, Anthropic, fal.ai, Meta) process data on our behalf.
        </p>
        <p>
          <strong>Data deletion:</strong> email{" "}
          <a href={`mailto:${ILETISIM_EPOSTA}`}>{ILETISIM_EPOSTA}</a> with your Instagram username
          and we will delete your records within 30 days. You can also remove the app&apos;s access
          at any time in Instagram under <em>Settings → Websites and apps</em>.
        </p>
      </section>
    </main>
  );
}
