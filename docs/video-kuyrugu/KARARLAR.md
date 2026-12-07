# Video kuyruğu — karar günlüğü

Her karar: tarih, karar, gerekçe. Yeni karar en alta eklenir; eski karar
değişirse silinmez, üstü çizilip yenisine bağlanır — neden alındığını bilmeden
neden geri alındığı anlaşılmaz.

---

### K1 · 2026-09-25 · Video işlenmez, yalnızca caption üretilir
İlk taslakta ışık/renk ayarı ve altyazı gömme (subtitle-pipeline aşamaları)
vardı. Kullanıcı çıkardı: "videoda işlem kısmını boşver, sadece caption."
Sonuç: ffmpeg yok, worker yok, her şey Vercel'de.

### K2 · 2026-09-25 · Ayrı sunucu yok; özellik content-approval-saas içine
Oracle Always Free / ev bilgisayarında Docker worker değerlendirildi (K1'den
önce, ffmpeg gerekiyordu). K1 ile gereksizleşti. Onay, iki fazlı Reels yayını,
token yenileme, e-posta ve IDOR kalıpları burada hazır ve testli.

### ~~K3 · 2026-09-25 · Onay kullanıcının tercihi (`requireApproval`)~~ — yerini K33 aldı
~~Kullanıcı: "onay gelmesini istemese bile video otomatik yayınlanabilsin."
Varsayılan **açık** (güvenli taraf).~~ Kapalıyken yayın `ApprovalAudit`'e
`auto_approved` olarak yazılır ki kimin/neyin karar verdiği izlenebilsin —
**bu kısım K33'te de geçerli**, artık her portal yayını için.

### K4 · 2026-09-25 · Her yayın sonucu e-postayla bildirilir
Başarı (link) ve hata (neden) her zaman, onay modundan bağımsız. Ek olarak
her iki modda "yarın şu yayınlanacak" hatırlatması — onay kapalıyken
kullanıcının son görme şansı bu.

### K5 · 2026-09-25 · Depolama Cloudflare R2, bucket gizli, imzalı URL
Kullanıcı kararı. Gerekçe: 10 GB ücretsiz + ücretsiz dışarı aktarım (video
portalda izleniyor, Instagram ve fal indiriyor). Public bucket / `r2.dev`
yerine süreli imzalı URL: alan adı gerekmez, erişim kapsam kontrolünden sonra
üretilir. Açık risk: Instagram'ın imzalı URL'den çekip çekemediği (V1'de
doğrulanacak). Mevcut Blob akışı yerinde kalır.

### K6 · 2026-09-25 · Önce Furkan, yapı çok müşterili
Stil `Client.captionStyle` alanında, ayarlar `PublishSettings`'te müşteri
başına. İlk sürümde yalnızca bir müşteri doldurulur; kayıt/faturalama yok.

### K7 · 2026-09-25 · Zamanlama QStash ile (5 dk tick) — yerini K32 aldı
Vercel Hobby cron'u günde bir ve ±59 dk. Para harcanmayacağı için Pro yok.
QStash zaten kullanılan Upstash'in parçası; günde 288 tick. Günlük Vercel
cron'ları güvenlik ağı. **Bu karar Neon'un compute maliyetini hesaba katmadı;
bkz. K32.**

### K8 · 2026-09-25 · Kaçırılan slot telafi edilmez
Slot saatinden 1 saatten fazla geçmişse yayın yapılmaz, `skipped` yazılır.
Aksi halde bir kesinti sonrası birikmiş videolar art arda yayınlanır —
sayfa için kötü, kullanıcının seçtiği ritmi bozar.

### ~~K9 · 2026-09-25 · Onay açıkken sıradaki ilk ONAYLI video yayınlanır~~ — K33 ile anlamsız
~~Alternatif "baştaki onaylanmadıysa slotu boş geç"ti. Seçilen yol yayın
ritmini korur; kullanıcı istemediği videoyu zaten onaylamamış olur.
Hiç onaylı yoksa slot boş geçer ve e-posta gider.~~ Ritim ilkesi kaldı:
baştaki videonun caption'ı hazır değilse sıradaki hazır video yayınlanır.

### K10 · 2026-09-25 · Yükleme anında caption, arka planda QStash ile
Toplu yüklemede (20 video) tek istekte hepsini üretmek 60 sn'yi aşar.
Video başına ayrı QStash mesajı: her biri kendi fonksiyonunda, otomatik
tekrar denemeli.

### K11 · 2026-09-25 · Kareler tarayıcıda çıkarılır
Konuşmasız videoların (kâğıda yazı yazma) caption'ı için görsel bağlam şart.
Sunucuda ffmpeg olmadığı için `<video>` + `canvas` ile 6 kare tarayıcıda
alınır.

### K12 · 2026-09-25 · Caption modeli `claude-sonnet-5`
Maliyet. Caption kısa ve kurallı bir iş; kalite yetmezse model tek satırda
değişir.

### K13 · 2026-09-25 · Faz adları V0–V5
TODOS.md'de F1–F14 ürün boşluklarına ait; karışmasın diye bu işin fazları
"V" (video kuyruğu) önekini kullanır.

### K14 · 2026-09-25 · fal Whisper mp4'ü doğrudan kabul ediyor
V2'de gerçek videoyla denendi (fal deposu URL'i; `.mov` da kabul edildi).
R2 imzalı URL ile deneme anahtarlar gelince yapılacak. Whisper süresi çok
değişken: aynı 33 sn video soğuk başlangıçta 65 sn, sonra 5–21 sn. Whisper'a
30 sn bütçe; aşarsa post `failed` (tekrar denenebilir) olur, QStash tekrar
dener — yarıda bırakılan fal işi fal tarafında yine ücretlenir (birkaç sent).

### K14b · 2026-09-25 · fal, R2 imzalı URL'i okuyor (doğrulandı)
99 MB'lık örnek video gizli bucket'a yüklendi, 1 saatlik imzalı GET URL'i
`audio_url` olarak verildi: Whisper 15.8 sn'de transkript döndü. Bucket'a
imzasız erişim reddediliyor; CORS ön kontrolü canlı adres ve localhost için
204. Açık kalan tek dış doğrulama: Instagram'ın imzalı URL'den Reels
konteyneri kurması (test hesabı gerekiyor).

### K20 · 2026-09-25 · QStash US bölgesinde
Neon `us-east-1`, Vercel fonksiyonları varsayılan `iad1`: QStash'in de US
bölgesinde olması her tick'in okyanus aşmasını önlüyor. Token/imza anahtarları
bölgeye özel olduğu için `QSTASH_URL` zorunlu ve `qstash.ts`'te açıkça
veriliyor.

### K21 · 2026-09-25 · Instagram, R2 imzalı URL'den Reels kuruyor (doğrulandı)
Furkan'ın hesabında, 1 saatlik imzalı R2 URL'iyle Reels container'ı açıldı:
31 sn'de `FINISHED`. `media_publish` BİLİNÇLİ OLARAK çağrılmadı — asıl
bilinmeyen Instagram'ın gizli bucket'tan indirebilmesiydi, yayın adımı zaten
mevcut testli kod. Yayınlanmayan container 24 saatte düşüyor; hesapta iz yok.
Böylece planlanan dış doğrulamaların hepsi tamamlandı (K14b, K20, K21).
Prod'da QStash imzası da doğrulandı: imzasız/sahte imza 401, gerçek mesaj 200.

### K15 · 2026-09-25 · altText şimdilik saklanmıyor
Claude alt text üretiyor ama portal postunda (Reels) onu tutacak alan yok;
`PostImage.altText` görsel satırına ait. Şema kararı bekliyor — Instagram
Reels API'sinin alt text alıp almadığı da o kararın parçası.

### K16 · 2026-09-25 · Uydurma yasağı kanca ve nota da uygulanır
İlk prompt sürümü "yaygın yanlış" kancasını ve "Küçük not"u videoda
olmayan içerikle doldurdu; kaynağı stil belgesindeki kalıplardı. Prompt'a
"her cümlenin dayanağını kontrol et" eklendi, `caption-stili.md` yumuşatıldı.
Ayrıca Whisper sayıları yanlış duyabiliyor ("15" → "50"): portal caption'ın
otomatik üretildiğini ve kontrol edilmesi gerektiğini söyler.

### K17 · 2026-09-25 · Günlük özetin tekrar koruması süreç içinde
"Bugün gönderildi" bilgisi bellekte; aynı gün farklı bir soğuk instance'ta
ikinci tetik olursa özet iki kez gider. Tam çözüm `PublishSettings`'e bir
kolon (şema). Günlük cron günde bir koştuğu için kabul edildi.

### K18 · 2026-09-25 · Instagram bağlı değilse slot video harcamaz
Token yok ya da süresi dolmuşsa slot `failed` yazılır, müşteri ve ajans
e-posta alır, video kuyrukta kalır — bir sonraki slotta tekrar denenir.

### K19 · 2026-09-25 · Portal davranış kararları (V3)
- Yükleme taslağı `status: draft` ile başlar, `complete` onu `pending` yapar:
  yarım kalan yükleme hiçbir akışa girmez ve "kuyruktan çıkarılmış" videodan
  ayrılır (ikisinde de `queuePosition` null).
- Red videoyu kuyruktan da çıkarır. Onay için caption `ready` olmalı.
- Yeniden üretme onaylı videonun onayını geri alır (yeni metni kimse görmedi).
- "Tekrar dene" `failed → idle` + `slotAt` temizlenir; "sona at" çıkarılmış
  videoyu geri alır.
- Magic link GET'te harcanmaz, sayfadaki buton POST'la tüketir: e-posta
  tarayıcılarının linki önceden açması tek kullanımlık token'ı yakmasın.
- Giriş maili yanıttan sonra (`after()`) gider: yanıt süresinden adresin kayıtlı
  olup olmadığı anlaşılmasın.
- Süre (≤ 90 sn) ve dikeylik yalnızca tarayıcıda kontrol ediliyor; tarayıcının
  açamadığı video (bazı HEVC .mov) karesiz yüklenir. Instagram yine reddederse
  yayın `failed` olur ve e-posta gider.
- Kapsam dışı: "tüm cihazlardan çık", yeniden üretmede eski caption sürümü,
  ajans panelinde kuyruk görünümü.

### ~~K22 · 2026-09-25 · Yüklemede 1:1 kırpma, tarayıcıda~~ → K24 ile iptal
Sayfa videoları dikey çekip kare yayınlıyor; ilk canlı yayın dikey çıktı.
Kullanıcı kararları: son görünüm yalnızca kare (dolgu/yazı yok); çerçeve
varsayılan orta, kaydırılabilir; video başına "Kare / Orijinal", varsayılan
kare. Kırpma sunucuda değil kullanıcının tarayıcısında (Mediabunny,
WebCodecs): ücretsiz, 60 sn sınırı yok, K2 bozulmuyor. Kırpma başarısızsa
sessizce orijinale düşülmez, kullanıcıya sorulur. Ayrıntı:
[`V6-kare-kirpma.md`](V6-kare-kirpma.md).

### K23 · 2026-09-25 · Portal PWA olacak; iOS için kodla giriş (V7)
Yükleme telefondan yapılacak. Yerel uygulama (App Store) yerine PWA: ücret ve
inceleme yok, kod tabanı aynı. iOS'ta ana ekran PWA'sının çerezleri
Safari'den ayrı olduğu için magic link PWA'da oturum açmıyor → e-postaya 6
haneli, tek kullanımlık, hash'li, 5 deneme sınırlı kod. Service worker API ve
oturumlu yanıtları asla önbelleğe almaz. Kullanıcı kararları: kapsam V7a
(kurulum + kodla giriş) + V7b (parçalı, kaldığı yerden devam eden yükleme) +
V7c (Web Push bildirim, e-posta yedek) + V7d (Android paylaşım hedefi);
öncelikli cihaz iPhone; uygulama adı ve ikonu **sayfaya özel** (dinamik
manifest, `Client.app*` alanları). Ayrıntı: [`V7-pwa.md`](V7-pwa.md).

### K24 · 2026-09-25 · V6 (kare kırpma) iptal — video telefonda hazırlanır
K22'yi geri alır. Kullanıcı: "videolar her zaman kare olmayabilir, farklı
türde videolar da yüklenebilir"; kırpma ve renk ayarını yükleyen kişi
telefonda yapacak (iPhone Fotoğraflar'da Kırp → en-boy oranı → Kare var).
Tarayıcıda kırpmanın riskleri (iPhone rotasyon üst verisi, HEVC/WebCodecs
desteği, telefon ısınması) hiç doğmuyor; K1 ("video işlenmez") aynen
geçerli. "Kare değilse uyar" önerisi de videolar kare olmak zorunda
olmadığı için alınmadı.

### K25 · 2026-09-25 · Müşteri oturumu kaydırmalı (V7a)
PWA'da her 30 günde bir yeniden giriş istemek (kod beklemek) kötü deneyim.
Çerez kalan süre 15 günün altına düşünce yenilenir: kullanılan cihaz hiç
düşmez, bırakılan cihaz 30 günde düşer; oturum zaten her istekte DB'den
doğrulandığı için erişim kaldırma anında etkili kalır.

### K26 · 2026-09-25 · PWA kapsamı `/portal` (eğik çizgisiz) + kod denemelerine günlük tavan (V7a)
Kapsam eşleşmesi düz önek karşılaştırması: `/portal/` kapsamı açılış sayfası
`/portal`'ı kapsamaz, `start_url` kapsam dışına düşer ve en çok açılan
sayfada çevrimdışı yedek çalışmaz. Bu yüzden manifest `scope` ve SW kaydı
`/portal`. Kod girişinde token başına 5 deneme tek başına yetmiyor (dakikada
yeni kod istenerek günde ~21 bin tahmin, ~%2 isabet) → kullanıcı başına 24
saatte 20 hatalı kod tavanı; tavan yalnızca kod yolunu kapatır, link çalışır.
Manifest `<link>`'i `crossorigin="use-credentials"` ile elle yazılıyor: Next
15.5 bunu yalnızca preview'da ekliyor; çerezsiz istenen manifest Android'de
uygulamayı hep varsayılan adla kurardı. Oturum yenileme `POST
/api/portal/session` + görünmez `SessionKeeper` (middleware yok).

### K27 · 2026-09-25 · Uygulama ikonu Furkan'ın kendi illüstrasyonundan
İlk ikon (genel çizgi karakter) ve referanslı üretilen adaylar kullanıcı
tarafından beğenilmedi (renkler; saç uçlarının sarıya kaçması). Kullanıcı
sayfanın mevcut illüstrasyonunu verdi: yeşil halka ve beyaz köşeler görselin
kendi krem zeminiyle (`#F2E4D3`) dolduruldu, yüze odaklı kare kesit alındı,
set `scripts/pwa-ikon-uret.mjs` ile üretildi (`public/icons/furkan-teacher/`).
Yeni model çağrısı yok.

### K28 · 2026-09-26 · Yayın günleri: tek gün kümesi × tek saat listesi (V8)
Kullanıcı her gün yayın istemeyebilir ("yalnız Pzt/Per/Cum", "yalnız
Pazartesi 19:00"). Model: `PublishSettings.days Int[]` (ISO 1 = Pazartesi … 7
= Pazar, müşterinin `timezone`'una göre YEREL gün); `slots` her seçili günde
geçerli. **En az bir gün zorunlu** — hiç yayın istemeyenin yolu "Yayını
duraklat", iki ayrı "kapalı" hâli olmasın. **Güne göre farklı saat YOK**
("Pzt 09:30, Cum 19:00"): ekranda iki satırlık ayar ve tek filtre yeterli;
istenirse `schedule: {day, time}[]` modeline geçilir (açık soru). Varsayılan
tüm günler: göç mevcut ayarları değiştirmez. K8 (kaçan slot telafi edilmez)
aynen geçerli; seçili olmayan günde slot hiç doğmaz, `SlotRun` de yazılmaz.
Belge: [`V8-yayin-gunleri.md`](V8-yayin-gunleri.md).

### K29 · 2026-09-25 · Giriş ekranı kimliği: imzalı iz çerezi (V7)
K23'ün "oturum yokken nötr kimlik" kuralı, oturumu düşen Furkan'ın kendi
uygulamasını ana ekrandan açıp "VİDEO KUYRUĞU" görmesine yol açıyordu. Başarılı
girişte (link ve kod — ortak `setClientSessionCookie`) ve kaydırmalı yenilemede
`cas_portal_kimlik` çerezi yazılır: yükü yalnızca `clientId` + bitiş, AUTH_SECRET'ten
ayrı etiketle (`cas-portal-kimlik-v1`) türetilmiş anahtarla HMAC-imzalı, `k1`
önekli; `httpOnly`, `secure` (prod), `sameSite=lax`, `path=/portal` (API'lere hiç
gitmez), **1 yıl**. Oturum yokken giriş ekranı, iOS meta'sı ve manifest bu izden
yalnızca **ad, ikon ve tema rengini** çözer; oturum varsa oturum kazanır; imza
tutmuyor, süresi dolmuş ya da müşteri silinmişse varsayılan. İz hiçbir yetki
vermez (oturum kontrolleri ona bakmaz; izli-oturumsuz istek 401). **Çıkışta
silinmez** — amacı tam da oturum gittikten sonra markayı göstermek; cihaz o
uygulamayı zaten o ad ve ikonla taşıyor. Aynı cihazda başka müşteriye girilirse
iz ona geçer (son giriş kazanır). Portal kullanıcısı silinse de iz müşteri
durdukça markayı göstermeye devam eder — bilinen, kabul edilmiş sınır.
Bu değişiklikten önce giriş yapmış cihaz izi ilk yeniden girişte ya da oturum
yenilemesinde alır.

### K30 · 2026-09-28 · R2 saklama süreleri: yayın 2 gün, kuyruk dışı 3 gün (V9)
Kullanıcı kararı. R2'nin ücretsiz katmanı 10 GB; video ~50 MB, günde bir
video temizliksiz birkaç ayda doldurur. **Yayınlanan** (`published`/`duplicate`)
videonun mp4'ü ve ilk kare dışındaki 5 kare yayından **2 gün** sonra silinir;
satır ve ilk kare (kapak) kalır — geçmiş listesi ve mükerrer yayın koruması
satıra bakıyor, Instagram'da kopyası var. **Kuyruk dışı** video (reddedilen
ya da kuyruktan çıkarılan) `Post.outsideAt`ten **3 gün** sonra tamamen silinir
(satır + tüm nesneler, portalın "Sil" yoluyla aynı: `deleteOutsideVideo`);
kartta ve detayda "3 gün sonra / Yarın / Bugün silinecek" sayacı, takvim günü,
müşterinin saat diliminde. `outsideAt` red ve "kuyruktan çıkar"da yazılır,
geri almada ve "sona at"ta sıfırlanır; `updatedAt` yetmezdi (caption üretimi
sayacı sıfırlardı). Göç anında zaten kuyruk dışında olanlara `NOW()`: merge'le
hiçbiri hemen silinmez. Temizlik **saatte bir** kuyruk tick'inde (saatin ilk
tick'i, yayından sonra; K32'den beri her slot uyandırmasında) ve günlük cron'da
emniyet ağı olarak; sıra her yerde
DB önce, R2 sonra — R2 hatası öksüz nesne bırakır, kırık video değil;
artıkları `scripts/r2-denetim.mjs` raporlar/siler. Panelden silinen portal
postunun nesneleri de artık silinir. Tasarım: V7 kanvası "Güncelleme 28 Eyl (4)".

### K31 · 2026-09-29 · Portal depolama göstergesi: anlık R2 listesi, engelleme yok (V10)

Kullanıcı isteği: Furkan Ayarlar'da "kullanılan / 10 GB" ve "yaklaşık N video
daha sığar" görsün. Sayı her açılışta R2'den **anlık** toplanır
(`prefixUsage`: müşteri önekindeki nesneler + yarım çok parçalı yüklemelerin
parçaları); boyut DB'de tutulmaz — tutmak her silme yolunda senkron
gerektirirdi, V9 temizliği sayesinde liste tek istek. Birimler 1000 tabanlı
(Cloudflare paneli gibi), ondalık Türkçe virgül (yükleme ekranındaki
`fileSize` de virgüle geçti). "Kaç video daha" = kalan / (video + kare) ortalaması;
3 videodan az örnekte sabit 75 MB. %80'de "Yer azalıyor", bir video bile
sığmıyorsa "Yer doldu". ~~**Yükleme engellenmez** (kullanıcı kararı): R2 10 GB'ı
aşınca yüklemeyi durdurmaz, aşanı ücretlendirir; gösterge yalnızca haber verir.~~
→ K35: 9 GB'ta yükleme kapanır, gösterge de 9 GB'a göre sayar.
Kota bucket'ın tamamı — ikinci müşteri gelirse bölünmeli.
Cloudflare panelindeki "Bucket Size" güvenilmez: 29 Eyl'de 2.14 GB derken
gerçek 1.4 GB'tı (Metrics grafiği: 28 Eyl öğlen anlık tepe, sonra düz); doğru
sayı `prefixUsage` / `scripts/r2-denetim.mjs`. Tasarım: V7 kanvası
"Güncelleme 29 Eyl".

### K32 · 2026-10-30 · Tick slot saatinde uyanır, periyodik değil (V11)

**Olay:** prod Neon 2026-10-19 09:20 UTC'den itibaren her bağlantıyı reddetti,
11 gün boyunca panel, portal, onay linkleri ve kuyruk kapalı kaldı. Sebep
ücretsiz planın 100 CU-saatlik aylık kotası. Neon compute'u 5 dk boşta kalınca
uyutuyor; K7'nin `*/5` tick'i bu boşluğu hiç bırakmadı: 744 saat × 0,25 CU ≈
186 CU-saat/ay. Tick'li ilk tam ay olan Ekim'de kota 19'unda bitti. Prisma bunu
yalnızca P1001 olarak gösterdi; 402'yi Neon'un HTTP ucu söyledi.

**Karar:** periyodik tetikleyici yok. Her slot anı için `notBefore`'lu **tek
seferlik** QStash mesajı kurulur (`queue-wake.ts`). Kurulum ayar kaydında, günlük
`pending-reminders`'ta ve `POST /api/queue/arm` ile yapılır. Ufuk 6 gün (ücretsiz
planda gecikme tavanı 7 gün), aynı ana düşen slotlar tek mesajı paylaşır. Tick
bitmemiş iş bırakırsa kendine takip kurar: bütçe dolduysa 60 sn, Instagram
işliyorsa 120 sn. 30 dakikadan eski container'a takip kurulmaz, günlük cron'a
kalır. Tahmini maliyet: slot başına ~5 dk compute, birkaç müşteriyle ayda
~15–25 CU-saat.

**Kurulanlar kendi tablomuzda (`QueueWake`):** QStash'in tekilleştirme penceresi
yalnızca 10 dk. Günlük senkron aynı saatleri her gün yeniden gönderseydi günlük
1.000 mesajlık kota şişerdi; ayar değişince eski saatleri iptal etmek için de
`messageId` gerekiyor. Sıra: önce satır (P2002 = başkası kurdu), sonra mesaj.

**Seçilmeyenler:**
- QStash cron zamanlamaları (slot başına bir tane): ücretsiz planda en fazla 10.
- Saatlik "emniyet tick'i": her uyanma compute'u ~5 dk açık tutuyor, ayda
  ~17 CU-saat; onun yerine 6 günlük ufuk ve günlük senkron var.
- Vercel Hobby cron: günde bir, ±59 dk.
- GitHub Actions cron: 15–60 dk gecikme.
- Ücretli Neon: kullanıcı kararı, para harcanmayacak (K7 ile aynı).

**Erken uyarı:** günlük cron Neon API'sinden kullanımı okur, %70'te uyarır
(`neon-usage.ts`). DB'ye ulaşılamayınca crash dalları Neon'u yoklar; kota
dolduysa tek ve sabit anahtarlı bir "kota doldu" uyarısı gider (`db-health.ts`).

### K33 · 2026-11-14 · Portalda müşteri onayı kaldırıldı

**Karar (kullanıcı):** "yeni video yüklendikten sonra gelen onay sistemini
kaldıralım, onay sistemi hiç yokmuş gibi." Portala yüklenen video caption'ı
hazır olunca kuyruktaki sırası geldiğinde yayınlanır. Portalda Onayla/Reddet,
"Onay bekliyor" rozeti, onay anahtarı, "Onaylarsan: …" tahmini, "N video
onayını bekliyor" e-postası/bildirimi ve "onaylı video yoktu" boş slot sebebi
yok. Müşterinin elinde kalan kontroller: caption düzenleme / yeniden üretme,
sıralama, kuyruktan çıkarma, duraklatma ve günlük "yarın şu yayınlanacak"
özeti (K4 — artık yayından önce son görme şansı tam olarak bu).

**Uygulama — "onay kapalı" yolu kalıcı oldu:** tick sırası gelen `pending`
videoyu yayından hemen önce `autoApprovePost` ile onaylar
(`ApprovalAudit.action = auto_approved`, `ip = system`). Yayın kilidinin
`status: approved` koşulu (CLAUDE.md değişmezi) aynen duruyor; onay yalnızca
insandan kuyruğa geçti. Ajansın onay linki (`/approve/[token]`) ve ajans akışı
bu kararın DIŞINDA.

**Veri:** göç yok. Bugün `pending` duran videolar ilk slottan itibaren sırayla
yayınlanır. K33 öncesinde reddedilmiş videolar "Kuyruk dışı"nda kalır;
`/restore` onları tek dokunuşla `pending` olarak sona alır (yeni red
üretilmiyor, bu yol zamanla boşalır).

**`PublishSettings.requireApproval` kolonu bu değişiklikte DÜŞÜRÜLMEDİ:** PR'a
push edilince preview build göçü prod'a uygular ve o sırada canlıdaki eski kod
kolonu okuyor (CLAUDE.md "PR'a push = prod şema göçü"). Kod kolonu ne okuyor ne
yazıyor; ayar ucu gövdede gelirse yok sayıyor (önbellekteki eski PWA
gönderebilir). Kolonu düşüren göç ayrı bir PR — TODOS.md.

### K34 · 2026-11-15 · Oturumsuz cihazda dağıtımın varsayılan müşterisi
Uygulama `portal.enesmemduhoglu.tech`'e taşındı (`vercel.app` mobil operatörde
engelli). K29 izi origin'e bağlı olduğu için eski adreste kaldı: Furkan yeni
adresi açıp girişten önce "Ana Ekrana Ekle"ye bastı, iOS nötr "Kuyruk" adını
ve varsayılan ikonu kopyaladı. Kullanıcı kararı: adres Furkan'ın, giriş
yapılmamış cihaz da onun adı ve ikonuyla görmeli. `PORTAL_DEFAULT_CLIENT_ID`
(env, prod'da Furkan'ın müşteri id'si) oturum ve izden SONRA, nötr
varsayılandan ÖNCE gelir; yalnızca ad/ikon/renk verir, hiçbir yetki vermez.
Env boşsa K23'ün nötr kimliği aynen geçerli. İz env'i ezer (aynı cihazda son
giriş yapılan müşteri), silinmiş müşterinin izi env'e düşer.

### K35 · 2026-11-24 · Günlük adet tavanı yerine depolama tavanı; tek seferde 50 video
Kullanıcı kararı: "tek seferde 50 video yüklenebilsin; 10 GB'ın 9'u dolunca
daha video yüklenemesin, günlük sınır koyma." Müşteri başına 24 saatte 40
video tavanı (`PORTAL_DAILY_UPLOAD_LIMIT`) kaldırıldı: koruduğu şey R2'nin
ücretsiz katmanıydı, ölçü de artık o. `POST /api/portal/upload` bucket'ın
TAMAMININ doluluğunu R2'den anlık okur (`prefixUsage("clients/")`, K31'deki
liste; yarım çok parçalı parçalar dahil) ve mevcut + seçimin beyan edilen
toplamı 9 GB'ı aşarsa 403 döner, taslak yazmaz. Okunamazsa 502 (sığar
sayılmaz). 1 GB pay: tavan say-sonra-yaz (eşzamanlı iki seçim birlikte
geçebilir), boyut istemcinin beyanı (`complete` yalnızca 300 MB üst sınırını
doğruluyor) ve kareler hesapta yok. Ayarlar göstergesi de 9 GB'a göre sayıyor
ki "yaklaşık N video daha sığar" gerçekten yüklenebilecek sayı olsun. Tek
seferlik sınır 20 → 50 (`MAX_FILES_PER_UPLOAD`; istemci seçicisi aynı sabiti
kullanıyor). 50 dosyada `complete` (120/dk) ve `parts` (240/dk) hız tavanları
yetiyor. Kabul edilen risk: sızmış bir oturum günlük sınır olmadan bucket'ı
9 GB'a kadar bir seferde doldurabilir — ücretli katmana taşamaz, yalnızca
yüklemeyi kilitler; temizlik (K30) ve "Sil" yer açar.

### K36 · 2026-11-25 · Reklam görselleri portaldan: ek paylaşım, "her N–M videoda bir", tek seferlik (V12)
Furkan özel ders veriyor. Hesaba giren kişi bunu hemen anlasın diye tek sayfalık
reklam görselleri (`furi1/_reklam/ozel-ders/seri/`, 50 adet, 2160×2700) videoların
arasına serpiştirilecek. Önce "elle atarız" denmişti. Ritmi elle tutmak zahmetli
olduğu için portala alındı. Kullanıcı kararları:
- **Ek paylaşım.** Reklam video slotunu almaz, kendi saatinde (`adSlot`, video
  ile aynı yayın günleri) ek post olarak çıkar.
- **"Her N–M videoda bir".** Hedef `[adMinGap, adMaxGap]` aralığından çekilip
  saklanır (`adNextAfter`). Sabit mod ("her 5 videoda bir") min = max demek,
  ayrı mod kolonu yok. Sayaç son reklamdan (`adCountFrom`) beri yayınlanan
  portal VİDEOSUNU sayar. Hedefe ulaşıldıysa sıradaki reklam saatinde havuzdaki
  ilk görsel çıkar. Günde en fazla bir reklam.
- **Sabit metin.** Ayarlardaki varsayılan caption kullanılır; reklama özel metin
  verilebilir. AI üretimi yok.
- **Tekrar yok.** Her görsel bir kez yayınlanır. Havuz bitince reklam durur,
  bir kez "havuz boşaldı" e-postası ve push gider.

Model: reklam `isAd` + `imageKey` (R2, `clients/<id>/ads/<postId>.jpg`) taşıyan
bir portal postu ve `queuePosition`ı hep null. Reklamı video kuyruğuna koymak,
kuyruğun her sorgusuna `isAd` filtresi eklemek demekti. Ters yön (portal video
metotlarına `isAd: false`) tek yerde: `client-scoped-db` kapsamı.

Havuz sırası (V12c, kullanıcı isteği): ilk sürümde yükleme sırasıydı ve
değiştirilemiyordu. Artık `Post.adPosition` (Float, `queuePosition` deseni)
var ve portalda basılı tutup sürükleyerek değişiyor
(`POST /api/portal/ads/[id]/move`, saf hesap `portal-order.ts > planMove`).
Ayrı kolon, çünkü `queuePosition`ı paylaşmak reklamı video kuyruğuna sokardı.
Konum yükleme taslağında, seçim sırasıyla veriliyor: yükleyici görselleri
paralel tamamlıyor, konum tamamlanmada verilseydi sıra "hangisi önce bitti"ye
dönerdi. Göç mevcut havuzu `createdAt` sırasıyla numaraladı.

İdempotency için `SlotRun`'a `kind` (`video`|`ad`) eklendi, UNIQUE
`(clientId, slotAt, kind)`. Yetim kapatma ve sonuç kancası böylece reklamda da
çalışıyor. Vadesi gelmemiş ya da penceresi kaçmış reklam saati için satır
YAZILMAZ: reklam çıkmaması sıradan bir gün, "boş slot" bildirimi gürültü olurdu.

Uyandırma (K32) yalnızca reklamı açık, duraklatılmamış ve havuzu dolu müşteriye
kurulur. Maliyeti günde en fazla bir ek uyanma.

Instagram'ın gizli R2'den imzalı URL ile GÖRSEL çekebildiği 2026-11-25'te prod
token'ıyla, yayın yapılmadan doğrulandı (`scripts/ig-gorsel-dogrula.mjs`):
container 9,4 sn'de `FINISHED` oldu. Video için K20 döneminde yapılan doğrulamanın
görsel eşi.

Görsel JPEG olmak zorunda (Instagram `image_url`), ≤ 8 MB, oran 4:5…1.91:1. Oran
yüklemede sunucuda, JPEG başlığından okunur (`jpeg-size.ts`). Yayınlanan
reklamın görseli silinmez: geçmişte kapak olarak kalır, 50 görsel ≈ 100 MB.

### K37 · 2026-12-06 · Çok platform: YouTube + TikTok, aynı gün farklı video, arşiv (V13)
Furkan'ın telefonu doluyor. Instagram'da yayınlanmış ~150 videoyu YouTube
Shorts'a ve TikTok'a da koyup silmek istiyor. Kullanıcı kararları:
- **Instagram değişmez** (günde 2). YouTube önce, TikTok sonra.
- **Aynı gün aynı video yok.** Tek havuzdan platform başına sıra: arşiv
  (yalnız YouTube/TikTok) → taze → tekrar → boş slot. Kıtlıkta tekrar kabul.
- **X = 1 takvim günü** (müşteri saat dilimi, 24 saat değil). **Instagram
  rezervi 3 gün:** YouTube/TikTok, Instagram'ın önümüzdeki 3 gününün taze
  videolarına dokunamaz.
- **Arşiv** hem YouTube'a hem TikTok'a gider, Instagram'a asla. Geçici bölüm:
  bitince portaldan kalkar.
- **R2'ye ödeme yok.** Arşiv, K35'in 9 GB tavanının altında, kuyruğa pay
  bırakarak boş alanla sınırlı yüklenir.
- **YouTube/TikTok saatlerini kullanıcı seçer** (slot sayısı = günlük video).
  Arşiv dönemi hedefi günde 4–5.
- **Ek (2026-12-07): günleri de platform kendisi seçer.** İlk karar
  Instagram'ın günlerini paylaşmaktı; portaldaki ilk kart "Bu saatlerde
  paylaş" anahtarı + yalnız saat sorunca kullanıcı Instagram kartıyla aynı
  gün/saat seçimini istedi. Anahtar kalktı: gün ya da saat seçilmemişse
  platform kapalı (`PlatformSchedule.days` boş = kapalı; Instagram'daki "boş =
  her gün" kuralının tersi).
- **Ek (2026-12-07): arşiv TikTok'u da bekler.** Arşiv videosunun dosyası,
  TikTok bağlı olmasa bile YouTube VE TikTok'a gidene kadar R2'de kalır.
  Gerekçe: müşteri arşive yükleyip telefondan siliyor; YouTube'dan sonra
  silinseydi o video TikTok'a hiç gidemezdi. Bedeli: TikTok gelene kadar
  arşiv birikir, alan dolunca arşiv yüklemesi durur (kuyruk etkilenmez).
- **Ek (2026-12-07): her video her platforma.** "Aynı gün farklı video"
  paylaştırması bırakıldı: kuyruğa yüklenen video önce Instagram'a, ertesi
  günlerden itibaren YouTube'a (ileride TikTok'a) da gider; aynı gün iki
  platformda çıkmama kuralı sürer. YouTube/TikTok sırası: Instagram'dan
  gelenler (en eskisi önce) → arşiv. Instagram rezervi kalktı. Gerekçe:
  Instagram'a giden video Geçmiş'e düşüp başka yere gitmiyordu, kullanıcı
  onu yeniden arşive yüklemek zorunda kalacaktı. Yeni video şimdilik
  TikTok'u beklemez (bağlı değil); TikTok çalışınca bekleyecek — kod
  bağlı platformu zaten bekliyor, ek değişiklik gerekmez.
- **Tekrar için tutma 7 gün:** tüm etkin platformlara gitmemiş videonun mp4'ü
  2 değil 7 gün sonra silinir (K30 genişler). Arşiv videosu bu sayaçtan muaf,
  iki platform tamamlanınca silinir.
- **Vercel'de kalınır.** Fluid açık, Hobby proje varsayılanı 300 sn. 60 sn
  kodun seçimi. Yükleme tick'te değil, ayrı 300 sn'lik route'ta.

Seçilmeyenler:
- Cloudflare'e taşıma: tek iş için OpenNext + Prisma + NextAuth riski.
- Her videoyu her platforma koymak: kullanıcı aynı gün farklı içerik istedi.
- R2'yi ücretli katmana geçirmek: kullanıcı kararı.

Ayrıntı ve teknik öneri: [`V13-coklu-platform.md`](V13-coklu-platform.md).

---

## Açık sorular

- **V7 ikon deposu:** ilk sürümde `public/icons/<müşteri>/`; çok müşteride
  Blob mu — V7a'da karar.
- **Preview'da test:** R2 CORS preview adreslerini kapsamıyor — V7'de karar.

- ~~**R2 10 GB'a yaklaşınca?**~~ Kapandı → K30 (yayınlanan video 2 gün,
  kuyruk dışı 3 gün sonra silinir).
- **Müşteri caption'ı düzenledikten sonra "yeniden üret" basarsa** elle
  yapılan düzenleme kaybolur — onay diyaloğu yeterli mi, eski sürüm mü
  saklanmalı? V3'te karar.
