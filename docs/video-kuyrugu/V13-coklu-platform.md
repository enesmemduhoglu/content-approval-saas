# V13 — Çok platform: YouTube Shorts + TikTok, arşivden güncele yetişme

> **Durum: ⬜ tasarım (2026-12-06), kod yok.** Karar: K37. Faz durumu:
> [`FAZLAR.md`](FAZLAR.md). Ürün kararlarının hepsi kullanıcıdan; teknik
> kısım (§6–§9) öneri, uygulamaya başlarken onaylanacak.

## 1. Neden
Furkan videoları telefonunda tutuyor ve cihazın alanı doluyor. Instagram'da
yayınlanmış ~140–150 videoyu YouTube Shorts'a ve TikTok'a da koymak, sonra
telefondan silmek istiyor. Instagram bugünkü gibi devam edecek. YouTube ve
TikTok günde daha fazla video atarak arşivi eritecek ve güncele yetişecek.

## 2. Kararlar (K37, kullanıcı)
- **Instagram değişmez:** günde 2 slot, bugünkü kuyruk.
- **Sıra:** önce YouTube, sonra TikTok.
- **Aynı gün aynı video olmaz.** Platformlar aynı gün farklı video paylaşır.
  Video sayısı azalınca tekrar kaçınılmaz ve bu kabul.
- **Arşiv:** telefondaki eski videolar, zaten Instagram'da. **Hem YouTube'a hem
  TikTok'a** gider, Instagram'a asla. Geçici bir bölüm: bitince portaldan
  kaldırılır, üç platforma yükleme sürer.
- **YouTube/TikTok sıklığı ve saatleri kullanıcının:** portalda platform
  başına saat listesi. Slot sayısı günlük video sayısıdır (`PublishSettings.slots`
  deseni). Arşiv dönemi için hedef günde 4–5.
- **X = 1 takvim günü**, müşterinin saat diliminde (24 saat değil). Aynı video
  iki platformda aynı gün çıkmaz, ertesi gün herhangi bir saatte çıkabilir.
- **Instagram rezervi = 3 gün.** YouTube/TikTok, Instagram'ın önümüzdeki 3
  günü için gereken taze videolara dokunamaz.
- **Tekrar için tutma süresi = 7 gün** (§5).
- **R2'ye para ödenmez.** Arşiv yüklemesi boş alanla sınırlı. Müşteri alan
  açıldıkça yükler.
- **Platform: Vercel'de kalınır.** Fluid Compute açık, Hobby'de proje
  varsayılanı `maxDuration` 300 sn (panelden 2026-12-06'da görüldü). Bugünkü
  60 sn kodun kendi seçimi: kurtarma yolları (`publish-recovery.ts`,
  `queue-db.ts`, tick) "kilit sahibi en fazla 60 sn yaşar" varsayıyor. Yükleme
  bu yüzden tick'te değil, ayrı bir route'ta 300 sn ile koşar (§7).
  Cloudflare'e taşıma reddedildi: OpenNext + Prisma + NextAuth uyumu tek bir
  iş için fazla risk.

## 3. Seçim algoritması
Tek havuz var. Her platform kendi slot saatinde uyanır ve aşağıdaki
öncelikle **bir** video seçer. Saf fonksiyon, `queue.ts > pickNext`in
platformlu hali (öneri adı `pickForPlatform`).

**Aday:** müşterinin portal videosu.
- caption'ı hazır;
- dosyası R2'de (`videoKey` dolu);
- bu platformda yayınlanmamış, uçuşta değil, kalıcı başarısız değil;
- **slotun takvim gününde** (müşteri saat dilimi) başka bir platformda
  yayınlanmamış ya da o güne ayrılmamış. X kuralı budur.

**Öncelik (2026-12-07'den beri — her video her platforma):**
- **Instagram:** taze kuyruk videosu, `queuePosition` sırasıyla; yoksa
  tekrar (başka platformda çıkmış, Instagram'a gitmemiş).
- **YouTube/TikTok:**
  1. **Aktarma:** başka platformda (pratikte Instagram'da) çıkmış, bu
     platforma gitmemiş kuyruk videosu. En eski ilk yayın önce.
  2. **Arşiv:** arşiv sırasıyla.
  3. **Taze:** YALNIZCA Instagram yayın yapamıyorken (duraklatılmış, bağlı
     değil, token bitmiş). Yapabiliyorken yeni video önce Instagram'a gider.
  4. Hiçbiri yoksa slot boş: `SlotRun(outcome: empty)`.
- Instagram rezervi kalktı: YouTube/TikTok yeni videoya dokunmadığı için
  Instagram'ın önünü kesemiyor.

**Örnekler:**
- **3 yeni video, günde 1'er slot, sıra IG < YT < TT.** 1. gün Instagram v1;
  YouTube ve TikTok boş (v1 bugün Instagram'da). 2. gün Instagram v2,
  YouTube v1. 3. gün Instagram v3, YouTube v2, TikTok v1. Her video her yere,
  hiçbiri aynı gün iki yerde değil.
- **Arşiv dolu, günde 5 YouTube saati.** Her gün Instagram'ın dünkü 2 videosu
  aktarılır, kalan 3 saat arşivi eritir.

İlk sürüm (2026-12-06) videoları platformlara PAYLAŞTIRIYORDU (Instagram 1,
4, 7 · YouTube 2, 5, 8 …) ve Instagram'a 3 günlük rezerv ayırıyordu. Kullanıcı
2026-12-07'de her videonun her yere gitmesini istedi: aksi hâlde Instagram'a
giden video YouTube'a ancak kıtlıkta "tekrar" olarak gidiyordu ve kullanıcı
onu yeniden arşive yüklemek zorunda kalacaktı.

**Yarış:** aynı ana düşen YouTube ve TikTok slotları aynı tick'te işlenir.
"Bugün ayrıldı mı" kontrolü ile ayırma (claim) arasında başka bir tick araya
girmemeli. Seçim + ayırma müşteri başına tek kilit altında yapılır
(`pg_advisory_xact_lock(clientId)` önerisi). Ayırmanın kendisi yine koşullu
yazımdır: `PostPublication(postId, platform)` UNIQUE, INSERT'i başaran alır
(SlotRun deseni).

## 4. Arşiv
- **Yükleme:** portalda ayrı bir "Arşiv" bölümü. Yüklenen video `isArchive`
  işaretli, `queuePosition` hep null. Instagram'ın `isEligible`i kuyrukta
  olmayanı zaten almaz, yani Instagram yolu arşivi kendiliğinden dışlar.
- **Kapsam:** portalın video sorguları reklamdaki gibi `isArchive: false`
  ile kapsanmalı (`client-scoped-db`). Yoksa arşiv videosu "Kuyruk dışı"
  listesine düşer ve `purgeOutside` mantığına karışır.
- **Sıra:** yükleme seçim sırası, taslakta verilen konum (`archivePosition`,
  K36'daki `adPosition` gerekçesi: paralel tamamlama sırayı bozmasın).
  Sürükleyerek sıralama ilk sürümde yok.
- **Caption:** arşiv videosu da otomatik caption'dan geçer (aynı hat).
- **Kapasite:** K35'in 9 GB bucket tavanı geçerli. Arşive ek olarak **kuyruk
  payı** bırakılır: arşiv yüklemesi ancak mevcut kullanım + seçim + kuyruk
  payı ≤ 9 GB ise kabul edilir. Pay için önerilen değer 2 GB ≈ 40 video.
  Kuyruğa yükleme bugünkü gibi yalnızca 9 GB'a bakar, yani arşiv kuyruğu
  hiçbir zaman kilitlemez. Portal "arşive ~N video daha" gösterir (K31
  göstergesinin aynı hesabı, eşik farklı).
- **Bitiş:** arşiv boşalınca portaldaki bölüm kaldırılır. Algoritmanın 1.
  adımı boş havuzda zaten hiçbir şey yapmaz. `isArchive` /
  `archivePosition` kolonlarını düşürmek şart değil. Düşürülecekse önce kod,
  sonra ayrı PR'da kolon (CLAUDE.md "PR'a push = prod şema göçü").
- **Hesap:** ~150 arşiv × 2 platform ≈ 300 yükleme. Platform başına günde
  4–5 slotla ~30–38 gün.

## 5. Depolama (R2) — saklama kuralları
K30'un "yayından 2 gün sonra mp4'ü sil" kuralı şöyle genişler:
- **Normal video:** müşterinin **etkin** tüm platformlarında yayınlandıysa
  (ya da kalıcı başarısız olduysa) sonuncusundan 2 gün sonra arşivlenir.
  Etkin platform = bağlı ve slotu olan. Değilse ilk yayından **30 gün**
  sonra (güvenlik süresi; ilk sürümde 7 gündü, her video her yere gitmeye
  başlayınca YouTube'a gitmeden siliyordu). TikTok bağlı değilken yeni video
  onu beklemez; TikTok çalışınca etkin sayılacağı için kendiliğinden beklenir.
- **Arşiv videosu 7 gün sayacından muaf:** YouTube **ve** TikTok
  tamamlandığında (yayın ya da kalıcı başarısızlık) silinir. Yoksa YouTube
  kotasının dolduğu bir gün video TikTok'a gitmeden silinebilirdi.
  2026-12-07: bu bağlantıdan BAĞIMSIZ — TikTok henüz bağlı değilken de
  beklenir (K37 eki).
- **Kalıcı başarısızlık** (format, telif, platformun reddi) ajansa
  `notifyAgencyTeam` ile bildirilir. Video sonsuza kadar alanda kalmaz.
- **Silme tablosu:** `PUBLISHED_VIDEO_TTL_MS` 2 → 7 gün, yeni "tüm etkin
  platformlar tamam" koşulu, `videoArchivesAt` ve portal sayacı aynı
  kuraldan (`retention-rules.ts` tek kaynak kalır).
- **Bedeli:** yayınlanan video 2 yerine en fazla 7 gün durur. Günde ~10
  yayınla en kötü durumda ~70 video ≈ 3,5 GB. Bu, arşive kalan alanı
  azaltır ve §4'teki gösterge bunu dürüstçe yansıtır.

## 6. Veri modeli (öneri)
Göçlerin hepsi toplayıcı. Instagram'ın sıcak yolu (`Post.publishStatus`,
yayın kilidi, kurtarma) **taşınmaz**.
- `enum Platform { instagram youtube tiktok }`
- `PostPublication`: `postId`, `platform` (youtube|tiktok), `status`
  (`claimed → uploading → published | failed | failed_permanent`),
  `slotAt`, `externalId` (YouTube videoId / TikTok publish_id),
  `uploadUri` (YouTube yükleme oturumu, kurtarma için), `publishedAt`,
  `error`, `attempts`. UNIQUE `(postId, platform)`.
  - Instagram bu tabloya şimdilik girmez. "Instagram'da yayınlandı" =
    `Post.publishStatus IN (published, duplicate)`.
- `ClientChannel`: `clientId`, `platform`, şifreli `refreshToken`
  (`enc:v1:`, `crypto.ts`), `externalAccountId`, `displayName`, `status`
  (`connected` | `revoked`), `connectedAt`. UNIQUE `(clientId, platform)`.
  Instagram'ın `Client` kolonları olduğu gibi kalır.
- `PlatformSchedule`: `clientId`, `platform`, `slots String[]`,
  `enabled`. Gün kümesi açık soru (§10).
- `Post.isArchive Boolean @default(false)`, `Post.archivePosition Float?`.
- `SlotRun.platform Platform @default(instagram)`, UNIQUE
  `(clientId, slotAt, kind, platform)`. Eski satırlar ve eski kod
  `instagram`.

## 7. YouTube
- **Bağlama:** portal Ayarlar → "YouTube'u bağla". Google OAuth, kapsam
  `youtube.upload`. Müşteri kanalı ve marka hesabını onay ekranında seçer.
  Refresh token şifreli olarak `ClientChannel`'a yazılır.
  - Ajans girişinin Google projesi **kullanılmaz**: ayrı proje açılır, ki
    hassas kapsam doğrulaması ve YouTube kotası giriş akışını etkilemesin.
- **Akış:**
  1. Tick slotta seçer ve ayırır, sonra `POST /api/youtube/upload/[pubId]`
     için QStash mesajı bırakır. Tick'in 60 sn varsayımları değişmez.
  2. Upload route'u (`maxDuration = 300`, QStash imzası):
     - koşullu UPDATE ile `claimed → uploading` (`count === 0` → çık);
     - access token yenilenir;
     - resumable oturum açılır ve **`uploadUri` önce DB'ye yazılır**;
     - mp4 R2'den akıtılarak gönderilir;
     - dönen `videoId` ile `published` yazılır.
  - İki fazlı değil: işleme bitince video kendiliğinden yayına çıkar,
    yoklama yok.
- **Kurtarma:** bağlantı koparsa (P1017) ya da süre dolarsa, `uploading`
  satırı için saklanan `uploadUri`'ye `Content-Range: bytes */N` sorulur.
  Yükleme tamamlanmışsa `videoId` oradan alınır, yarımsa kaldığı yerden
  devam edilir. Baştan yüklemek mükerrer video demektir.
  `recoverInterruptedPublishes`in yanına eklenir. Fonksiyon `neverThrows`
  ile sarılır.
- **Video bilgileri:**
  - `title` ≤ 100 karakter, `<`/`>` yok. Kaynak: caption'ın ilk satırı ya da
    otomatik caption'ın ayrı ürettiği başlık.
  - `description` = caption.
  - `selfDeclaredMadeForKids: false` açıkça gönderilir.
  - Dikey ve ≤ 3 dk video kendiliğinden Shorts olur.
- **Kota:** `videos.insert` 1.600 birim, günlük 10.000 birim → **tüm
  müşteriler toplamında günde ~6 yükleme**. Portalda YouTube slot sayısının
  üst sınırı buradan gelir. Artış denetim formuyla istenir.
- **Hatalar:**
  - `invalid_grant` → `ClientChannel.status = revoked`, video harcanmaz
    (Instagram'daki "bağlı değil" deseni), `notifyAgencyTeam`.
  - Kota doldu (`quotaExceeded`) → slot boş, video harcanmaz, ertesi gün
    sürer.

## 8. TikTok
- **Content Posting API.** Denetimden geçmemiş uygulamanın her paylaşımı
  `SELF_ONLY`'dir (yalnızca hesap sahibi görür). Denetim, paylaşımdan önce
  kullanıcıya gizlilik seçimi, yorum/duet/stitch ayarları ve açık rıza
  ekranı istiyor. Bu, slot saatindeki otomatik yayınla çelişir.
- **Başlangıç modu: taslak (inbox).** Video müşterinin TikTok uygulamasına
  düşer, müşteri tek dokunuşla yayınlar. Günde 4–5 video, günde 4–5 dokunuş
  demek: denetim başvurusu bu yüzden erken yapılmalı.
- **Aktarım: `FILE_UPLOAD` (önerim).** `PULL_FROM_URL` URL önekinin alan
  adı doğrulamasını istiyor. R2'nin imzalı URL'leri
  `*.r2.cloudflarestorage.com` üzerinde ve doğrulanamaz. Özel alan adı
  bucket'ı açmayı ya da bir proxy'yi gerektirir. `FILE_UPLOAD` YouTube'daki
  akıtma deseninin aynısı. *Uygulamadan önce güncel dokümandan
  doğrulanmalı.*
- **Durum:** sonuç `POST /v2/post/publish/status/fetch/` ile alınır
  (`SEND_TO_USER_INBOX` / `PUBLISH_COMPLETE` = gönderildi); sürekli yoklama
  değil (Neon, K32): baytlar bitince işçi kendine 60 sn gecikmeli tek
  QStash mesajı bırakır. `post.publish.*` webhook'ları da var ama imza
  doğrulamalı ayrı bir uç ister — V13d'de yok.
- **Token:** ~~access 24 saat, refresh ~365 gün~~ — access **2 saat**,
  refresh **180 gün** ve **her yenilemede refresh token DEĞİŞİR** (eskisi
  ölür). İki eşzamanlı yenileme kanalı koparır: yenileme müşteri başına
  danışma kilidinde (`channels.ts > tiktokAccessToken`). Refresh token'ın
  180 günü YENİLEMEYLE UZAMIYOR ("valid for 180 days after the initial
  issuance"): hesap 6 ayda bir yeniden bağlanmalı; süre dolunca
  `invalid_grant` → kanal kopuk, bildirim. Önceden uyarı kolon ister (kapsam dışı).
- **Açıklama metni:** `inbox/video/init` caption ALMIYOR; taslak açıklamasız
  gelir. Taslak gelen kutusuna düşünce push (`tiktokDraftPush`) müşteriyi
  video detayındaki "Açıklamayı kopyala" düğmesine götürür.
- **Taslak sınırı:** 24 saatte en fazla **5 bekleyen taslak**
  (`spam_risk_too_many_pending_share`). Müşteri taslakları açmazsa yükleme
  durur: 403'te slot boş geçer, video harcanmaz.
- **Denetimsiz doğrudan yayın:** yalnız gizli hesap + `SELF_ONLY`, 24 saatte
  en fazla 5 kullanıcı. Denetimden sonra da her paylaşımda gizlilik seçimi
  (varsayılansız), yorum/duet/stitch onayı ve müzik kullanım beyanı
  zorunlu — slot saatinde otomatik yayın bu kurallarla çelişir; taslak
  modu kalıcı olabilir.
- **Sandbox:** doküman "herkese açık video için Content Posting yok" diyor,
  ama taslak (inbox) modunda sorun çıkmadı: 2026-12-08'de sandbox
  anahtarlarıyla gönderilen ilk iki taslak Furkan'ın hesabında
  "Everyone" olarak paylaşıldı. En fazla 10 hedef hesap.
- **Hashtag:** TikTok gönderide en fazla 5 hashtag kabul ediyor; Instagram
  caption'ı ~14 etiketli. "Açıklamayı kopyala" `tiktok-caption.ts` ile ilk
  5 etiketi bırakıyor; Instagram/YouTube'a giden caption değişmiyor.
- **`FILE_UPLOAD`:** parça 5–64 MB (son parça ≤ 128 MB), sıralı `PUT` +
  `Content-Range`, ara parça 206, son 201; `upload_url` 1 saat geçerli.
  `init` access token başına dakikada 6 istek.
- Başvuru için `/kullanim-sartlari` ve `/gizlilik`te TikTok bölümü
  2026-12-08'de yazıldı; metin yalnız `user.info.basic` + `video.upload` ve
  taslak modunu taahhüt ediyor.
- **İnceleme formu** (production, "Explain how each product and scope
  works"): demo videosu olmadan kaydedilmiyor, metin kayboldu. Gönderirken:

  > Video Kuyruğu is a web app (portal.enesmemduhoglu.tech) where an English
  > teacher uploads short educational videos, edits their captions, and
  > chooses posting days and times for each platform. Login Kit +
  > user.info.basic: in Settings > Platforms the creator taps "Connect
  > TikTok" and authorizes the app. We read only the open_id and display
  > name, to show "Connected · <name>" in the portal and to know which
  > account receives the videos. Content Posting API + video.upload: at each
  > time slot the creator chose, our server uploads the next scheduled video
  > (FILE_UPLOAD) to the creator's TikTok inbox as a draft. The creator then
  > opens the TikTok app, reviews the caption, privacy and interaction
  > settings, and posts it themselves. We never post directly (Direct Post
  > is off) and never read other videos, followers or messages. Refresh
  > tokens are stored encrypted; disconnecting in the portal revokes access.

  Demo videosu sandbox'ta, `portal.enesmemduhoglu.tech` üzerinde: Ayarlar →
  TikTok'u bağla → TikTok onay ekranı (iki kapsam görünür) → "Bağlı · ad" →
  saat seç → slotta taslak TikTok gelen kutusunda → portalda "Açıklamayı
  kopyala" → TikTok'ta yapıştır ve paylaş.

## 9. Slotlar ve uyanma (Neon)
- Her slot bir `QueueWake`. Aynı ana düşen slotlar tek mesajı paylaşır
  (K32).
- Portal TikTok saatlerini **varsayılan olarak YouTube'unkilerin kopyası**
  açar; kullanıcı değiştirebilir. Aynı saat = tek uyanma iki platformu
  işler. Instagram 2 + YouTube/TikTok 5 ortak ≈ günde 7 uyanma. Ayrı
  saatlerle 12 olur, o da kotada rahat (slot başına ~5 dk compute).
- **Doğrulama:**
  - aynı platformda tekrar eden saat 400;
  - aynı platformun iki slotu arasında en az 30 dk (yükleme süresi);
  - farklı platformlar aynı saati paylaşabilir.
- Reklam saatinin video saatinden farklı olma kuralı yalnızca Instagram için
  geçerli kalır. Reklam YouTube/TikTok'a gitmez.
- **Arşiv bitince** 4–5 slot fazla kalır: yeni videolar bu hızı
  beslemez, YouTube/TikTok tekrara ya da boş slota düşer. Arşiv boşalınca
  portal bir kez uyarır ve sıklığı düşürmeyi önerir.

## 10. Sonradan verilen kararlar (2026-12-06, kullanıcı)
- **Gün kümesi:** ~~YouTube/TikTok Instagram'ın `days`ini paylaşır~~ —
  2026-12-07'de değişti: her platform kendi günlerini seçer, aç/kapa anahtarı
  yok, gün ya da saat seçilmemişse platform kapalı (K37 eki).
- **Bağlama:** müşteri portaldan yapar (kanal onun). Instagram ajans panelinde
  kalır.
- **YouTube başlığı:** otomatik caption ayrıca üretir (≤ 100), portalda
  düzenlenebilir.
- **Arşivin yeri:** Kuyruk ekranında "Kuyruk | Arşiv" sekmesi, Yükle'de
  "Kuyruğa / Arşive" seçimi. Alt çubuk 5 sekmede kalır.
- **Kuyruk payı:** 2 GB (öneri, itiraz gelmedi).
- **Tasarım:** V7 kanvasında "V13 · Çok platform" satırı, 7 artboard
  (https://claude.ai/artifact/WUckhyutaTLTtwo7V5CpYC).

## 11. Testler
**Unit (saf, `pickForPlatform` + saklama kuralları):**
- 9 taze, rezerv kapalı → 1,4,7 / 2,5,8 / 3,6,9.
- Arşiv varken YouTube/TikTok arşivden alır, taze havuza dokunmaz.
- Aynı saatte YouTube A1 → TikTok A2. Ertesi gün TikTok A1'i alabilir.
- Takvim günü sınırı müşterinin saat diliminde (23:30 İstanbul ≠ ertesi gün
  UTC). DST günü.
- Rezerv: Instagram 2 slot/gün, taze 6 → YouTube tazeye dokunmaz; taze 7 →
  bir tane alır. Instagram'ın gün ayarı değişince rezerv sayısı değişir.
- Tekrar: en eski ilk yayın önce. Dosyası silinmiş video aday değil.
  Instagram arşiv videosunu hiçbir zaman almaz.
- Hiç aday yok → null (boş slot).
- Saklama: tüm etkin platformlar tamam → hemen arşivlenir; değilse 7.
  günde. Arşiv videosu 7 günde silinmez, YouTube + TikTok tamamlanınca
  silinir. Bağlı olmayan platform beklenmez.

**Entegrasyon (gerçek Postgres):**
- Aynı post için iki platform eşzamanlı ayırma → yalnızca biri (kilit +
  UNIQUE).
- Upload route: `claimed` olmayan satır 409/çıkış; kilit tek kazanan.
- Kurtarma: `uploading` + `uploadUri`, sahte YouTube "tamamlandı" der →
  `published` + `videoId`, yeniden yükleme yok.
- `invalid_grant` → kanal `revoked`, video harcanmadı, ajans bildirimi.
- Kota doldu → slot `empty`, post adaylıkta kalır.
- Arşiv yükleme kapasitesi: 9 GB − kuyruk payı aşılırsa 403. Kuyruk
  yüklemesi aynı durumda kabul.
- IDOR: arşiv uçları başka müşterinin videosuna 404. Kanal bağlama
  callback'i yalnızca oturumdaki müşteriye yazar.
- `SlotRun` platformlu UNIQUE: aynı anda Instagram ve YouTube slotu iki
  ayrı satır.
- Göç: eski `SlotRun` satırları `instagram`, eski kod yeni şemayla
  çalışıyor.

## 12. Uygulama sırası
0. **Elle, hemen (kod beklemez, en uzun süren kısım):**
   - Google Cloud'da ayrı proje, OAuth onay ekranı doğrulaması
     (`/gizlilik`, Search Console'da `portal.enesmemduhoglu.tech`, demo
     videosu), YouTube API denetimi + kota artışı;
   - TikTok geliştirici uygulaması + Content Posting API + denetim (kullanım
     şartları sayfası da gerekebilir).
   - Beklerken YouTube'u Testing modunda kendi kanalında dene (refresh
     token 7 günde ölür). 2026-12-07: doğrulama beklenmeden "In production"a
     alındı — doğrulamasız uygulama 100 kullanıcıya kadar çalışıyor, token
     ölmüyor; bedeli bağlarken "doğrulanmamış uygulama" uyarısı. Test modunda
     yüklenen video da herkese açık çıktı.
1. **V13a:** veri modeli + `pickForPlatform` + saklama kuralı + Instagram'ın
   seçiminin yeni kurala geçmesi. Başka platform bağlı değilken davranış
   bugünküyle aynı.
2. **V13b:** YouTube bağlama + upload route + kurtarma + portal slot ayarı.
3. **V13c:** arşiv bölümü (yükleme, kapasite, sıra).
4. **V13d:** TikTok (taslak modu), denetim geçince doğrudan yayın.
5. **Arşiv bitince:** portal bölümünü kaldır.
