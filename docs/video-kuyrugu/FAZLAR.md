# Video kuyruğu — fazlar ve oturum devri

Tasarım: [`README.md`](README.md) · Kararlar: [`KARARLAR.md`](KARARLAR.md)

## Oturum devri

> Her oturum bu bölümü güncelleyerek biter. Yeni oturum buradan başlar.
> Yalnızca GÜNCEL durum yazılır; kapanmış işlerin ayrıntısı PR'larda ve git geçmişinde.

- **Son güncelleme:** 2026-12-21 (`claimPublication` transaction düzeltmesi)
- **Yeni oturum buradan başlasın (2026-12-21):**
  - **Açık iş:** sıfırlanan 4 TikTok satırının (aşağıda) bu düzeltmenin
    deploy'undan sonraki slotlarda gerçekten seçilip yayınlandığını görmek.
  - **Canlıda gözlemlenecek** (kod bitti, gerçek kullanımda görülmedi):
    3+ parçalı (≥ 48 MiB) ilk TikTok yüklemesi — ara parçanın kümülatif bayt
    sayımı belgeye dayanıyor, prod'da yalnız ilk parçanınki görüldü;
    Furkan'ın 40–50 videoluk ilk büyük yüklemesi (#116); oturum bir dahaki
    düşüşünde PWA'nın siyah ekran yerine giriş açması (#118).
  - **Kullanıcının dış işleri:** OAuth doğrulaması (Search Console, logo,
    demo videosu, Verification Center); YouTube API denetimi; TikTok
    sandbox + anahtarlar + demo videosu + inceleme (TODOS); Neon yedek
    branch'ini silmek; iki Short'un başlığını Studio'dan düzeltmek.
  - **Sonraki kod:** arşiv bitince bölümü kaldırmak.
  - **Bilinmeyen:** oturumun 2026-12-07 20:08'de neden düştüğü (30 gün,
    kullanıldıkça uzuyor; kod değişikliği oturuma dokunmadı). Aynı akşam
    20:15–20:35 arası telefonun istekleri sunucuya HİÇ ulaşmadı (Safari dahil,
    yalnız ev Wi-Fi'sinde; aynı ağdaki bilgisayar açıyordu) — ağ/telefon
    tarafı, sonra kendiliğinden düzeldi. Tekrar ederse: saat + Wi-Fi/mobil +
    Safari'de de mi; istek sunucuya ulaşıyor mu diye `vercel logs requests`.
- **2026-12-21 — `claimPublication` transaction'ı kendi kendine iptal ediyordu**
  (`fix/claim-publication-transaction`). Önce `create` deneyip P2002'yi JS'te
  yutuyor, sonra aynı transaction'da `updateMany` atıyordu; Postgres ilk hatadan
  sonra transaction'ı iptal ettiği için ikinci sorgu 25P02 ile düşüp müşterinin
  bütün tick'ini deviriyordu. Var olan bir yayın satırına çarpan HER seçimde
  olurdu; prod'da ilk kez aşağıdaki kurtarmadan sonra, 21.12 15:00 TikTok
  slotunda görüldü (slot boş geçti). Testler transaction dışında koştuğu için
  yakalanmamıştı. Düzeltme: önce koşullu yeniden açma, sonra
  `createMany({ skipDuplicates })`; testler artık `withClientPickLock` içinde.
- **2026-12-21 — TikTok `Content-Range` bir bayt kaymıştı**
  (`fix/tiktok-content-range-sayi`). #125 parça yanıtındaki `bytes 0-N/TOPLAM`'ın
  N'ini son baytın sırası sandı; N alınan bayt SAYISI. 20.12 18:00'den beri her
  yükleme ilk parçada "eksik" sayılıp 3 denemede `failed` oldu (sessiz, video
  TikTok'a bir daha seçilmiyor). Düzeltme: N yalnız 206'da ve kümülatif okunur,
  yalnız kanıtlanmış eksik durdurur; 201'e bakılmaz (kopya taslak açmasın). R2
  dilim kontrolü (20.12 yarım video) duruyor. Son denemede düşen YouTube/TikTok
  yüklemesi artık `sendAlert` ile uyarır. Kurtarma: deploy'dan sonra bu hatayla
  (`X/Y`, X = Y+1) `failed` kalan 4 satırın `attempts`ı 10:47Z'de 0'a çekildi —
  `openOnPlatform` onları yeniden aday yapar (seçimleri yukarıdaki hatayı açığa
  çıkardı).
- **2026-12-08 — dikey çevirme kapatıldı** (`fix/dikey-cevirme-kapali`).
  Kullanıcı kare videonun Shorts'taki özgün hâlini (`SAUSBSSP1eg`) beyaz
  bantlı 9:16 hâlinden (`D1yrWrTkgrc`) daha iyi buldu; YouTube ve TikTok
  işçisi artık özgün dosyayı yüklüyor. Kapatırken prod'da açık yükleme
  oturumu yoktu. `video-vertical.ts` geri dönüş için duruyor.
- **2026-12-08 — V13d TikTok, taslak modu** (`feat/v13d-tiktok`). Göç yok.
  - `tiktok.ts`: Login Kit (PKCE yok, `disable_auto_auth=1`), dönen refresh
    token, `inbox/video/init` + `FILE_UPLOAD` (16 MB parça), `status/fetch`,
    `fail_reason` sınıfları.
  - `channels.ts > tiktokAccessToken`: oku → yenile → yaz müşteri başına
    danışma kilidinde; yazma düşerse işlem dışında bir kez daha.
  - İşçi (`platform-upload.ts > runTiktok`) iki koşu: gönderim + baytlar,
    sonra 60 sn gecikmeli mesajla durum. `externalId` baytlardan ÖNCE;
    `uploadUri = null` = "baytlar gitti". 5 taslak / hesap yasağı = kota
    (slot boş, video harcanmaz).
  - Tick taslak sınırını önceden saymaz (2026-12-14'e kadar sayıyordu: kayan
    24 saat dünkü aynı slotu da alıp 5 saatte 4 taslak gönderiyordu); sınırı
    TikTok'un `spam_risk_*` cevabı söyler. Portal TikTok saat tavanı 5.
  - Portal: TikTok kartı bağlanabilir, dönüş mesajları platforma göre
    (`izin` = `video.upload` kapatılmış); video detayında "Taslak
    gönderildi" ve "Açıklamayı kopyala"; taslak düşünce push.
- **2026-12-08 — YouTube başlığı kesilmesin** (#119, canlıda).
  Kanal izlendi: dikey çevirme canlıda doğru (1080×1920, beyaz bant, Eğitim +
  etiket). Ama `youtubeBaslik`ı olmayan eski caption'lar (V13b öncesi;
  "her video her platforma" ile aktarılanların hepsi) ilk satırdan başlık
  alıyor ve satır 100'ü aşınca "…Benim, y…" diye kesiliyordu.
  `videoTitle` artık uzun metni cümle sonunda (alıntı içindeki nokta
  sayılmaz), yoksa yan cümle sınırında, en son kelime sınırında kısaltıyor.
  Göç yok. Elle kalan: `KuLzLnCWGaM` ve `D1yrWrTkgrc` başlıkları Studio'dan.
- **2026-12-07 — YouTube'a dikey (9:16) ve meta veri** (#117, canlıda doğrulandı).
  Arşivin eski kare videoları Shorts'ta "kalın" kutu çıkıyordu (YouTube
  dosyayı olduğu gibi gösteriyor). `video-vertical.ts`: işçi yüklemeden
  önce kare/4:5 videoyu ffmpeg'le 1080×1920'ye, üst-alta BEYAZ bantla
  çeviriyor (kullanıcı kararı; yazı kesilmez), kopyayı R2'de orijinalin
  yanına `.dikey.mp4` yazıyor — devam çağrısı aynı baytları okusun diye.
  Zaten dikey olan (dönüş bilgisi dahil) dokunulmaz; çevirme patlarsa
  orijinal gider. `ffmpeg-static` yalnız işçi fonksiyonuna izleniyor
  (`next.config.ts`). Saklama süresi dolunca kopya da silinir. Meta veri:
  kategori Eğitim (27), dil tr, etiketler hashtag'lerden. Gerçek ffmpeg'le
  test (`video-vertical.test.ts`); 30 sn'lik 1080×1080 tek çekirdekte ~9 sn.
- **2026-12-07 — her video her platforma** (`feat/v13-her-platforma`, K37 eki).
  `pickForPlatform`: YouTube/TikTok sırası aktarma (Instagram'da çıkmış,
  en eskisi önce) → arşiv; yeni videoya yalnızca Instagram yayın yapamıyorken
  dokunur. Instagram rezervi (`instagramReserve`) silindi. Saklamanın
  güvenlik süresi 7 → 30 gün (`REPEAT_VIDEO_TTL_MS`). Göç yok.
- **2026-12-07 V13c — arşiv** canlıda (#113).
  - Yükleme hedefi: `POST /api/portal/upload` ve `/upload/check` gövdesinde
    `target: "queue" | "archive"` (yoksa kuyruk — eski PWA). Arşiv taslağı
    `isArchive` + seçim sırasıyla `archivePosition`; `complete` arşivi kuyruğa
    sokmaz. Yükleme hattının metotları (`uploadScope`) kuyruk ve arşivde ortak.
  - Kapasite: arşiv kuyruğa 2 GB bırakır (`ARCHIVE_QUEUE_RESERVE_BYTES`,
    `archiveUploadBlockedReason`); kuyruk yüklemesi yalnız 9 GB'a bakar.
  - **Arşiv TikTok'u da bekler** (K37 eki, 2026-12-07): `fileReleaseAt`
    arşivde bağlantıdan bağımsız YouTube + TikTok ister. TikTok bağlanana
    kadar arşiv R2'de birikir, alan dolunca arşiv yüklemesi durur.
  - Portal: Kuyruk ekranında "Kuyruk | Arşiv" (`?sekme=arsiv`: platform
    sayaçları, kapasite, liste); Yükle'de "Kuyruğa / Arşive" seçimi
    (`?hedef=arsiv`); video detayı arşivi açar (kuyruk araçları yok, henüz
    hiçbir yere gitmediyse silinir); YouTube başlığı düzenlenir (PATCH
    `youtubeTitle`, YouTube'a yükleme başlayınca 409).
  - Geçmiş: YouTube'a giden taze video artık görünüyor (V13b'de kuyruktan
    düşüp hiçbir yerde görünmüyordu) + platform rozeti; saklama sayacı
    platformlu (`toCard` → `fileReleaseAt`).
  - Kanvastaki Kuyruk "Bugün" planı ve "~N günde biter" tahmini bilinçli
    olarak yok (kalabalık; tahmin TikTok yokken yanıltıcı).
- **2026-12-07 — PWA siyah ekran: oturum kontrolü akıştan önce** (#118).
  Oturum düşünce `/portal` 200 dönüp giriş yönlendirmesini `loading.tsx`
  iskeletinden SONRA, akış içinden gönderiyordu; Safari uyguluyor, iPhone ana
  ekran uygulaması siyah ekranda kalıyordu. Oturumlu sayfalar `(oturum)`
  route grubunda (URL'ler aynı), grubun düzeni kontrolü sınırın dışında
  yapıyor → gerçek 307. Canlıda doğrulandı (oturumsuz `/portal` → 307).
- **2026-12-07 — Yükle: iPhone bellek taşması** (#116). Seçilen BÜTÜN
  videoların kareleri yüklemeden önce çıkarılıp bellekte tutuluyordu; 40
  videoda ana ekran uygulaması çöküp yeniden açılıyordu (sunucuya istek hiç
  gelmiyordu). Seçimde artık yalnız süre/yön ölçülüyor, kareler sırası gelen
  videoda çıkarılıp yüklenince bırakılıyor (`ensureFrames`). Sınır 50.
  O gün GitHub Actions kesintideydi: CI başlamadı, kural setinde ("master
  korumasi") atlama izni olan yok → `--admin` merge de reddedildi; kapat/aç
  ile tetiklendi.
- **2026-12-07 — Arşiv sekmesi hızı** (#115). Kartların `<Link>` ön
  yüklemesi kapalı (her kart ayrı fonksiyon çağrısıydı), kalan yer
  `Suspense`le akıyor, `QueueTabs` sekmeyi anında seçili gösteriyor.
- **V13b — YouTube canlıda** (#112, 2026-12-07). Furkan'ın kanalı prod
  portalda iPhone PWA'dan bağlandı (PWA dönüşü çalıştı). İlk canlı yükleme
  21:59'da, herkese açık. Google uygulaması "In production" (doğrulamasız;
  bağlarken uyarı, 100 kullanıcı sınırı), kanal sonra yeniden bağlandı —
  token 7 günde ölmüyor. Test modunda "videolar private kalır" beklentisi
  yanlış çıktı: kilit uygulanmadı (Google sonradan uygulayabilir).
- **2026-12-06 V13a — çok platform temeli** (`feat/v13a-coklu-platform-temeli`,
  `docs/v13-coklu-platform`tan dallandı; push/PR yok). Kanal bağlı değilken
  davranış değişmez.
  - Göç `20261206120000_coklu_platform`, toplayıcı: `PostPublication`,
    `ClientChannel`, `PlatformSchedule`, `OAuthState`, `Post.isArchive/
    archivePosition/youtubeTitle`, `SlotRun.platform`. UNIQUE `(clientId, slotAt,
    kind)` → `+platform`; yenisi kurulmadan eskisi düşmüyor (SQL elle sıralandı).
    Boş DB ve 150 yayın + 35 kuyruk + reklam + 151 SlotRun'lı prod-benzeri DB'de
    sınandı, ikisinde de `migrate diff` "No difference detected".
  - `platform-pick.ts` (saf): arşiv → taze (IG rezervi) → tekrar → boş;
    `instagramReserve`.
  - Tick'in Instagram slotu yeni seçiciye ve müşteri kilidine geçti
    (`withClientPickLock`, `pg_advisory_xact_lock`).
  - SlotRun yardımcıları platformlu; `recordSlotOutcomeForPost` ve
    `closeOrphanSlotRuns` yalnız Instagram.
  - Portal kapsamı `isArchive: false`. Kuyruk listesi YouTube/TikTok'a gideni
    göstermiyor. `DELETABLE_OUTSIDE` arşivi ve yayın kaydı olanı kapsamıyor.
  - Saklama `fileReleaseAt`: tüm beklenen platformlar tamamsa +2 gün (K30),
    değilse ilk yayından +7 gün, arşiv iki platformu bekler.
  - Panel post silme ve müşteri silme yeni FK'lı tabloları temizliyor.
  - Testler: 1862 (yeni: `platform-pick.unit` 30, `coklu-platform` 12,
    `tick/platform` 3, `retention-rules` +7). `tsc` ve `build` temiz.
  - **Push uyarısı:** göç içeriyor. PR'a push edildiği an preview build onu
    prod Neon'a uygular (CLAUDE.md).
  - **Sıradaki:** V13b (YouTube). Önce Google başvuruları (§12 adım 0).
- **2026-12-06 V13 — çok platform tasarımı (K37), kod yok.** Furkan eski
  videolarını YouTube ve TikTok'a taşıyıp telefondan silmek istiyor. Ürün
  kararları tamam: [`V13-coklu-platform.md`](V13-coklu-platform.md) §2.
  Teknik kısım (§6–§9) öneri. Açık sorular §10'da. **İlk iş kod değil:** Google
  (OAuth doğrulaması + YouTube API denetimi) ve TikTok (Content Posting API
  denetimi) başvuruları haftalar sürebilir, §12 adım 0.
- **2026-11-25 V12c (iPhone geri bildirimi).**
  - Havuz basılı tutup sürükleyerek sıralanıyor (`adPosition`, göç `20261125180000_reklam_sirasi`; backfill mevcut sırayı koruyor).
  - Reklam saati çipi ortalandı (`.p-chip--solo`).
  - Varsayılan reklam metni alanda dolu geliyor (`portal-ads.ts > DEFAULT_AD_CAPTION`).
  - Alttan açılan sayfalar kendi içinde kayıyor ve arka sayfayı kilitliyor (`use-scroll-lock`).
  - Reklam sil düğmesi kırmızı.
- **2026-11-25 V12 — reklam görselleri (K36).** V12a (#101) ve V12b (#102) merge
  edildi; göç prod'da, reklam varsayılan kapalı.
  **Instagram ← R2 görsel doğrulandı** (`scripts/ig-gorsel-dogrula.mjs --calistir`,
  prod token, yayınsız): imzalı URL'den `image_url` container 9,4 sn'de açıldı ve
  `FINISHED` oldu. Ölçüm ajans görsel yayınındaki ~8,5 sn'yle aynı, tick'in
  bütçesine sığıyor.
  **Havuz dolu (2026-11-25):** 56 reklam `scripts/reklam-yukle.mjs --apply` ile
  Furkan'ın havuzuna yüklendi: `seri/01–50`, sonra `ozel-ders/1, 2, 3, 4, 6, 8b`.
  Hepsi `pending/idle`, prod'dan okunarak doğrulandı. Reklam ayarı KAPALI.
  **Kalan (portalda, elle):**
  1. Reklamlar → reklamı aç, sıklık / reklam saati / varsayılan metin → Kaydet.
  2. İlk reklam saatinde `SlotRun(kind: ad, published)` ve Instagram'da post gör.
  **Yapılmadı:** V7 tasarım kanvasına "Reklamlar" satırı eklenmedi (ekran
  doğrudan koddan; mevcut kart/sheet dili).
- **2026-11-24 K35 — günlük 40 video tavanı kalktı, yerine R2 doluluğu 9 GB.**
  Tek seferde 50 video (önce 20). Yükleme başlatma bucket'ın tamamını R2'den
  anlık sayar; mevcut + seçim 9 GB'ı aşarsa 403. Ayarlar göstergesi "/ 9 GB".
  Prod'da o gün: 13 video dosyası, 703 MB. Vercel'deki `PORTAL_DAILY_UPLOAD_LIMIT`
  env'i (varsa) artık okunmuyor, silinebilir.
- **2026-11-14 K33 — portalda onay yok.** Onayla/Reddet, onay anahtarı, "onay
  bekliyor" rozet/e-posta/push, "Onaylarsan" tahmini kalktı; tick her videoyu
  `auto_approved` ile onaylayıp yayınlar. **Canlıya çıkınca Furkan'ın kuyrukta
  bekleyen (onaysız) videoları da sırası gelince yayınlanır.** Kalan adım:
  `requireApproval` kolonunu ayrı PR'da düşür (TODOS). Aynı gün yapılan sağlık
  yoklaması: canlı portal sayfaları 200, `/api/health` ok, QStash DLQ boş, 1 Kasım'dan
  beri her tick 200. **Prod DB okuması izin denetimine takıldı** — açık SlotRun,
  takılı `publishing` ve token yenilemesi DB'den doğrulanamadı.
- **2026-11-07 portal düzeltmeleri** (bir ajan incelemesinden, testle yeniden üretildi):
  - Yüklemede QStash düşerse caption `pending` kalıyordu; sunucu 10 dk sonra
    `regenerate`'i kabul ediyordu ama portal düğmeyi `pending`de hep gizliyordu.
    Artık `isCaptionStuck` (sunucu koşulunun JS ikizi) doğruysa düğme açılır.
  - `upload`'da imzalama geri alma bloğunun dışındaydı: hata 500 kaçıyor, taslaklar
    24 saat günlük tavanı yiyor, çok parçalı yükleme iptal edilmiyordu. Artık 502 +
    geri alma, çok parçalı açılış hatasıyla aynı yol.
- **Prod 1 Kasım'da yeniden açıldı, V11 (#89) canlıda.** Kota sıfırlandı; slot
  uyandırması çalışıyor (SlotRun'lar slot dakikasına tam oturuyor). 31 Ekim slotları
  ürün kapalıyken geçtiği için `skipped` yazıldı.
- **2026-11-01 11:03 UTC olayı:** tick'te yayın kilidi tuttuktan sonra Neon bağlantısı
  koptu (P1017). Hatayı yazacak `markFailed` de koptu ve `publishApprovedPost` throw
  etti. Post `publishing`'de, container id'si boş kaldı; bu kombinasyonu hiçbir yol
  ilerletmiyordu. Instagram'a `media_publish` gitmedi. Düzeltme:
  - `neverThrows` sarmalayıcısı,
  - `recoverInterruptedPublishes` + `closeOrphanSlotRuns` (tick ve günlük cron).
  Takılı video aynı gün elle kuyruğa geri alındı (kullanıcı isteği):
  - post koşullu UPDATE ile `publishing → idle`, `slotAt` boş, kuyruk sırası korundu;
  - 11:03 SlotRun'ı `failed` olarak kapandı;
  - müşteriye mail gitmedi.
  **Deploy sonrası doğrula:** sistemde `outcome = null` SlotRun kalmamalı.
- **V10 (#87) canlıda** (merge 2026-09-29, prod deploy Ready). Canlıda
  `/portal/ayarlar` tarayıcıda denendi: "1,4 GB / 10 GB · Yaklaşık 116 video
  daha sığar", konsol hatasız. V7 kanvası canlıya göre temizlendi (kullanıcı
  kararı: eskiler silindi, sürüm geçmişinde duruyor): 6 ana ekran (Giriş,
  Kuyruk, Yükle, Video detayı, Geçmiş, Ayarlar) + "Video durumları" +
  "Uyarılar" satırları, 15 artboard. Yeni tasarım bu kanvasa satır olarak eklenir.
- **Canlı durum:** V0–V5, V7a/b/c ve V8 canlıda; #83 (portal analiz iyileştirmeleri +
  bu belge turu, göç `20260928100000_kaynak_dosya`) merge edildi. Furkan portalı
  iPhone'unda PWA olarak kullanıyor, kendi yayın gün/saatlerini seçti, yayın açık.
  Test dönemi kalıntıları (test portal kullanıcısı, yedek e-posta, duraklatılmış tek
  slot, test Reels'leri) artık yok — kullanıcı beyanı, 2026-09-28. Kapak düzeltmesinin
  (#81) iPhone'dan yükleme denemesi kullanıcı tarafından yapıldı.
- **V9 (#84) canlıda** (merge 2026-09-28 20:35 UTC, prod deploy Ready). Göç
  `kuyruk_disi_zamani` merge'de DEĞİL, PR'ın preview build'inde prod'a uygulandı
  (preview = prod DB; CLAUDE.md tuzağı güncellendi). Canlı yoklama: portal sayfaları
  200, imzasız tick/cron/API 401. **Temizlik canlıda doğrulandı** (29 Eyl 00:00 TR
  tick'i 200, hata logu yok): `r2-denetim` önce 19 video / 1382 MB / 114 kare,
  sonra 18 / 1313 MB / 109 — 2 günden eski tek yayının mp4'ü + 5 karesi gitti,
  kapak kaldı, sahipsiz 0. Kuyruk dışındakilerin sayacı göçle 28 Eyl 20:26 UTC'de
  başladı; ilk silme 2 Eki 00:00 TR tick'inde.
  Platform sorusu (2026-09-28): Vercel'de kalınıyor — video baytları Vercel'den
  geçmiyor, Hobby kota aşımında fatura çıkarmaz; Cloudflare'e taşımanın kazancı
  yok. Furkan ücretli müşteriye dönüşürse Hobby'nin ticari kullanım koşulu ayrıca
  ele alınır.
- **Sıradaki işler:** `TODOS.md` → "Video kuyruğu" bölümü (küçük kapak, V7c canlı
  doğrulaması, K17 özet tekrar koruması, K15 altText, V7d ertelendi). Kullanıcı
  2026-09-28'de başka bir işe geçti; bunlar kullanıcı başlatınca.
- **Dikkat:** Furkan'ın Instagram token'ı 2026-11-24'te bitiyor; yenileme cron'u 20 gün
  kala (~2026-11-04) devreye girer — o hafta yenilendiğini kontrol et. **2026-11-14'te
  hâlâ doğrulanmadı** (prod DB okuması engellendi); panelden bitiş tarihine bak.
- **Canlıda kurulu:** Vercel env (R2, QStash US, fal, Anthropic — Production + Preview),
  QStash schedule (`*/5 * * * *` → `POST /api/queue/tick`), R2 CORS + lifecycle (yarım
  çok parçalı yükleme 2 gün sonra iptal), Furkan'ın `captionStyle`'ı ve `Client.app*`
  alanları.
- **Prod okuma/merge:** Claude Code'un otomatik izin denetimi prod DB okumayı ve
  incelemesiz merge'ü engelleyebiliyor. Yeni oturumlar merge'den önce kullanıcıya
  sorar; şema göçü içeren PR `CLAUDE.md`'deki "Merge = prod şema göçü" kuralıyla
  sınanmadan merge edilmez.

## Elle yapılacaklar (repo yapamaz)

- [x] **Cloudflare R2:** (2026-09-25, yerel + Vercel) hesap, gizli bucket, yalnızca o bucket'a yetkili
      API token'ı → `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
      `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (Vercel + `.env.local`).
      Bucket CORS: portal alan adı + `http://localhost:3000`, `PUT`/`GET`.
- [x] **Upstash QStash (US bölgesi):** `QSTASH_URL`, `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`,
      `QSTASH_NEXT_SIGNING_KEY` (Vercel + `.env.local`).
- [x] **fal.ai:** `FAL_KEY` (subtitle-pipeline'daki anahtar kullanılabilir).
- [x] **Anthropic:** `ANTHROPIC_API_KEY`. (Vercel'e eklendiği kullanıcı beyanı; deploy sonrası doğrulanacak.)
- [x] **QStash schedule** (`*/5 * * * *` → `/api/queue/tick`) — 2026-09-25. **V11 ile kaldırılacak**, aşağıya bak.
- [ ] **V11 canlıya geçiş (sırayla, DB açıldıktan sonra):**
      1. PR push → preview build `QueueWake` tablosunu prod'a ekler → merge.
      2. `curl -X POST -H "Authorization: Bearer $CRON_SECRET" $APP_URL/api/queue/arm`
         → yanıtta `armed > 0`. QStash konsolunda önümüzdeki 6 günün slot saatleri görünmeli.
      3. **Ancak bundan sonra** Upstash'teki `*/5` schedule'ını sil. cron-job.org yedek
         tetikleyicisi aktifse onu da kapat (periyodik her şey compute'u uyutmaz).
      4. Neon: autoscaling zaten 0,25–0,25 CU (ek iş yok). `NEON_PROJECT_ID` Vercel'de
         var (entegrasyon yazdı). `NEON_API_KEY` **kullanıcı kararıyla şimdilik eklenmedi**
         (2026-10-31): %70 kontrolü sessizce atlanıyor. Neon'un kendi 80%/100% mailleri
         hesap sahibine gidiyor ama Ekim'dekiler Gmail "Güncellemeler" sekmesinde okunmadı.
         Eklenirse: proje kapsamlı API key → Vercel Production.
      5. İlk slotta `SlotRun(published)` ve Instagram'da yayın; ertesi gün Neon kullanım
         grafiğinde compute'un slot aralarında uyuduğunu gör.
- [x] **Furkan'ın `ClientUser` kaydı** ve portal ayarlarından yayın gün/saatleri
      (`PublishSettings`) — 2026-09-25 / 28.

## Fazlar

Durum: ⬜ başlamadı · 🟡 sürüyor · ✅ bitti. Her faz `core:faz` akışıyla:
branch → PR → bu dosyanın güncellenmesi.

### V0 — Belgeler ✅
- **Kapsam:** `docs/video-kuyrugu/` (bu dört dosya), `CLAUDE.md` ve
  `TODOS.md`'ye işaretçi. Kod değişikliği yok.
- **Kabul:** yeni bir oturum yalnızca bu klasörü okuyarak işe başlayabiliyor.
- **PR:** `feat/video-kuyrugu-belgeler`

### V1 — Doğrulama ve temeller ✅
- **Yapıldı (`feat/v1-temeller`):** şema göçü `20260925120000_video_kuyrugu` (yalnızca ekleme; eski veri üzerinde sınandı, drift yok), `storage-r2.ts`, `qstash.ts` + testleri, müşteri silme yolunun yeni tabloları temizlemesi, V2–V4'ün tüm npm bağımlılıkları (lock çakışması olmasın diye tek seferde).
- **Dış doğrulamalar tamam:** R2 (imzalı PUT/GET, CORS, gizli bucket), fal ← R2 URL, Instagram ← R2 URL (container FINISHED, yayınsız), QStash imzası prod'da (K14b, K20, K21).
- **Kapsam:**
  - Dış doğrulamalar (anahtarlar gelince; sonuçlar `KARARLAR.md`'ye):
    fal Whisper R2 imzalı mp4 URL'ini kabul ediyor mu; Instagram imzalı
    URL'den Reels konteyneri kurabiliyor mu; QStash ücretsiz kotası.
  - Şema göçü (`nextjs-prisma:goc`): `Post` alanları, `PublishSettings`,
    `SlotRun`, `ClientUser`, `ClientLoginToken`, `Client.captionStyle`.
  - `src/lib/queue.ts`: `dueSlots`, `pickNext`, `positionBetween` + testleri.
  - `src/lib/storage-r2.ts`: imzalı PUT/GET, `HeadObject`; env yoksa açık hata.
- **Kabul:** göç boş DB'de ve prod benzeri veride sorunsuz; `queue.ts`
  testleri saat dilimi, gün dönümü, kaçırılmış slot, duraklatma, onay
  modlarını kapsıyor; `tsc` + tüm testler yeşil.

### V2 — Caption üretimi ✅ (#62)
- **Sonuç:** `src/lib/caption/{transcribe,generate,validate,run,errors}.ts`, `POST /api/queue/caption/[postId]`, `scripts/caption-dene.ts`. 53 yeni test. Gerçek videoyla denendi (K14–K16).
- **Açık:** altText saklanmıyor (K15).
- **Kapsam:** `src/lib/caption/{transcribe,generate,validate}.ts`,
  `src/lib/qstash.ts` (imza doğrulama + mesaj yayınlama),
  `POST /api/queue/caption/[postId]`. `caption-stili.md` → Furkan'ın
  `captionStyle` alanı.
- **Kabul:** imzasız istek 401; doğrulama sınırları testli; dış servisler
  mock'lu testte `ready`/`failed` geçişleri doğru; mevcut videolarla elle
  deneme sonucu bu dosyaya not.

### V3 — Müşteri portalı ✅ (#65)
- **Sonuç:** magic-link girişi (`client-auth.ts`, HMAC çerez, her istekte DB doğrulaması), `client-scoped-db.ts`, `/api/portal/**`, `/portal/**` (yükleme + tarayıcıda kare, sürükle-bırak kuyruk, tahmini yayın zamanı, detay, geçmiş, ayarlar), `/clients`'ta "Portal erişimi", CSP'ye R2. ~170 yeni test (IDOR her route için). Kararlar K19.
- **Kapsam:** magic-link girişi (`src/lib/client-auth.ts`), müşteri kapsamlı
  `getScopedDb` varyantı, `/api/portal/*` route'ları (`nextjs-prisma:route-ekle`),
  `/portal` sayfaları: yükle (tarayıcıda kare çıkarma), kuyruk (sürükle-bırak),
  detay (caption düzenle / yeniden üret / onay), geçmiş, ayarlar.
- **Kabul:** IDOR testleri (A, B'nin kuyruğunu göremez/taşıyamaz/imzalı URL
  alamaz); `checkOrigin` + rate limit; UI testleri; elle yükleme denemesi.

### V4 — Yayın tick'i ve e-postalar ✅ (#63)
- **Sonuç:** `src/lib/queue.ts` (saf kurallar, DST testli), `queue-db.ts`, `POST|GET /api/queue/tick`, `publish-post.ts` onay koruması + R2 imzalı video URL'i + tek seferlik sonuç e-postası, `email-queue.ts`, `queue-digest.ts` (günlük cron'dan). 106 yeni test.
- **Açık:** günlük özetin tekrar koruması yalnızca süreç içinde (K17).
- **Kapsam:** `POST /api/queue/tick`, `SlotRun` idempotency, onay modları,
  `auto_approved` audit, tick içinde Reels'in tamamlanması, portal postunun
  onay yolunda anında yayınlanmaması, tüm e-postalar (README §6).
- **Kabul:** iki eşzamanlı tick → tek yayın; onay açıkken onaysız video
  asla yayınlanmıyor (ayrı test); hata kuyruğu durdurmuyor; e-posta
  şablonları testli.

### V5 — Canlıya geçiş ✅
- **Canlı test (2026-09-25):** 3 video yüklendi, üçünün caption'ı dakikalar içinde `ready`; onaylı olan 03:09 slotunda yayınlandı (container aynı tick'te `FINISHED`, tek sonuç e-postası), onaysız ikisi kuyrukta kaldı; 03:13 slotu onaylı video olmadığı için `empty` + e-posta. E-posta Gmail'de spam'e düşebilir — kullanıcıya "Spam değil" dedirt.
- **Kapsam:** QStash schedule, Furkan'ın kaydı ve ayarları, furi1'de Reels
  elle gönderim yolunun emekliye ayrıldığı notu, bir hafta onay açık modda
  izleme.
- **Kabul:** uçtan uca senaryo (README'deki doğrulama listesi) canlıda
  geçti; sonuç bu dosyaya yazıldı.
- **Kapanış (2026-09-28):** Furkan gerçek kullanıcı olarak portalda, gerçek yayın
  saatleriyle yayın açık; test kullanıcısı ve test verisi temizlendi.

### V6 — Yüklemede 1:1 kare kırpma ❌ İPTAL
- **Belge:** [`V6-kare-kirpma.md`](V6-kare-kirpma.md) (tarihsel) · Kararlar: K22 → K24.

### V7 — PWA (telefonda uygulama olarak) — belge: [`V7-pwa.md`](V7-pwa.md) · K23, K25
Öncelikli cihaz iPhone; ad/ikon sayfaya özel.
- **V7a — Kurulum + kodla giriş + mobil arayüz ✅** — altyapı (#72: dinamik
  manifest, iOS meta, SW + çevrimdışı sayfa, 6 haneli kodla giriş, kaydırmalı
  oturum); ikon (Furkan'ın kendi illüstrasyonu, K27); mobil arayüz, iOS kurulum
  bandı ve yeni sürüm bandı (#75); Furkan'ın `app*` alanları dolu, iPhone'da kurulu.
  Android'e özel "Uygulamayı yükle" (`beforeinstallprompt`) V7d'ye taşındı.
- **V7b — Dayanıklı yükleme ✅ (#71)** — 8 MB parçalı, kaldığı yerden devam,
  IndexedDB, wakeLock, 24 saatlik taslak temizliği (günlük cron). Gerçek R2'de
  denendi; gerçek iPhone testi bekliyor. R2 lifecycle kuralı kuruldu
  (2026-09-25): tamamlanmamış çok parçalı yüklemeler **2 gün** sonra iptal —
  günlük cron 24 saatte temizliyor, kural ikinci güvenlik ağı. Özgün plan: — R2 çok parçalı, kaldığı yerden devam,
  IndexedDB ilerleme, wakeLock, yarım yükleme temizliği. Şema:
  `Post.uploadId`. Kabul: §5.2.
- **V7c — Bildirimler (Web Push) ✅ (#74)** — VAPID, `PushSubscription` tablosu,
  yayın/hata/boş slot/caption hazır/günlük hatırlatma bildirimleri; e-posta yedek.
  Kalan canlı doğrulama (VAPID env'i + iPhone'da kilit ekranı bildirimi) `TODOS.md`'de.
- **V7d — Android paylaşım hedefi + yükleme düğmesi ⏸ ERTELENDİ (2026-09-25)** — `share_target` + SW, `beforeinstallprompt`.
  Kullanıcı kararı: bekletilecek. Furkan iPhone kullanıyor ve iOS PWA paylaşım
  hedefini desteklemiyor; Android kullanan bir müşteri gelince ele alınır
  (~yarım gün). Kabul: §7.

### V8 — Yayın günleri ✅ (#77) — belge: [`V8-yayin-gunleri.md`](V8-yayin-gunleri.md) · K28
Haftanın hangi günleri yayın olacağı (tek gün kümesi × tek saat listesi).
Göç `20260926130000_yayin_gunleri` (`PublishSettings.days`, varsayılan tüm
günler; eski veriyle sınandı), `slotInstants` yerel gün filtresi, ayar
doğrulaması (`field: "days"`, alan yoksa korunur), Ayarlar'da "Yayın günleri
ve saatleri" kartı (gün çipleri, hazır seçimler, canlı özet + sıradaki 3
yayın), kuyrukta "Perşembe · 19:00". Merge = prod göçü (toplayıcı; Furkan'ın
ayarı "her gün" kalır, günleri portaldan kendisi seçer).

### V9 — R2 depolama temizliği ✅ (#84) · K30
Yayınlanan videonun mp4'ü + 5 karesi yayından 2 gün sonra silinir, kapak
(ilk kare) kalır; kuyruk dışı (reddedilen/çıkarılan) video 3 gün sonra
tamamen silinir. `src/lib/retention-rules.ts` (saf kurallar + metinler),
`src/lib/media-retention.ts` (iş; saatte bir tick, günlük cron emniyet ağı),
`src/lib/r2-cleanup.ts` (`deleteOwnedObjects`, portal silme + panel silme +
temizlik ortak), göç `20260928140000_kuyruk_disi_zamani` (`Post.outsideAt`,
toplayıcı; kuyruk dışındakilere `NOW()` backfill — eski veriyle sınandı).
Portal: kuyruk dışı kartta ve detayda kum saatli sayaç, geçmişte "Video N gün
daha burada", arşivlenen yayının detayında kapak + "Video artık Instagram'da".
Ajans panelinden silinen portal postunun R2 nesneleri de silinir.
`scripts/r2-denetim.mjs`: kullanım + sahipsiz nesne raporu (`--sil` ile siler).
Tasarım: V7 kanvası "Güncelleme 28 Eyl (4)".

### V10 — Portal depolama göstergesi ✅ (#87) · K31
Ayarlar'da "DEPOLAMA" kartı: "1,4 GB / 10 GB", ince çubuk, "Yaklaşık N video
daha sığar"; %80'de turuncu, dolunca kırmızı; okunamazsa "Şu an okunamadı".
`storage-r2.ts` → `prefixUsage` + `clientStoragePrefix`, `storage-usage.ts`
(saf kurallar), `client-scoped-db` → `storage.usage()`, `storage-card.tsx`,
Ayarlar'da `Suspense` içinde. `r2-denetim.mjs` yarım yüklemeleri de raporlar,
`--sil` terk edilmişleri iptal eder. Şema göçü yok.
Tasarım: V7 kanvası "Güncelleme 29 Eyl".

### V11 — Kuyruk slot saatinde uyanır 🟡 (`feat/v11-slot-uyandirma`) · K32
5 dk'lık QStash tick'i Neon kotasını bitirip ürünü 11 gün kapattı; tick artık
yalnızca slot saatinde kurulmuş tek seferlik mesajla uyanıyor.
- `queue-wake.ts`: `desiredWakeTimes` (saf), `syncQueueWakes`, `scheduleFollowUp`,
  `followUpDecision`. Kurulum ayar PUT'unda, `pending-reminders`'ta ve
  `POST /api/queue/arm`'da.
- Göç `20261030193253_kuyruk_uyandirma`: `QueueWake` (yalnızca yeni tablo).
- Tick: `{kind}` gövdesi, bütçe dolduğunda ya da Instagram işlerken takip mesajı,
  R2 temizliği slot uyandırmalarında.
- `db-health.ts`: P1001 → Neon HTTP yoklaması → tek "kota doldu" uyarısı (tick ve
  üç cron'un crash dalı).
- `neon-usage.ts`: %70 erken uyarısı.

### V12 — Reklam görselleri ✅ (canlı doğrulama bekliyor) · K36
Tek sayfalık reklam görselleri videoların arasına ek paylaşım olarak çıkar:
"her N–M videoda bir", kendi saatinde, her görsel bir kez.
- **V12a — altyapı (#101).**
  - Göç: `Post.isAd`/`imageKey`, `SlotRun.kind` + UNIQUE `(clientId, slotAt, kind)`,
    `PublishSettings.ad*`.
  - `ads.ts` (saf kurallar), `jpeg-size.ts`.
  - Tick'te `processAdSlot`, `publish-post` R2 görsel dalı.
  - Uyandırmada `adWakeSlot`.
  - `/api/portal/ads/{upload,[id]/complete,[id],[id]/retry,settings}`.
  - Temizlik yolları: taslak, panel silme, `r2-denetim`.
- **V12c — ekran düzeltmeleri + havuz sıralama (`feat/v12c-reklam-ekran-duzeltmeleri`).**
  Reklam saati çipi, dolu varsayılan metin, sheet kaydırma/kilit, kırmızı sil,
  havuzda basılı tut-sürükle (`ads.move`, `POST /api/portal/ads/[id]/move`).
- **V12b — portal arayüzü (#102).**
  - `/portal/reklamlar`: "Sıradaki reklam" kartı, ayar formu (`ad-settings-form`:
    Sabit / Aralık, reklam saati, varsayılan metin), yükleyici (`ad-uploader` +
    `ad-image-client`: oran seçimde, JPEG değilse ya da 8 MB üstüyse canvas'tan
    yeniden kodlama), havuz (`ad-pool`: 4:5 ızgara, Sıradaki/Hata rozeti, alttan
    sayfada metin düzenle / sil / tekrar dene, yayınlananlar).
  - Kuyrukta "Sıradaki reklam: 3 video sonra · Cuma · 21:00" satırı
    (`portal-ads.ts > nextAdProjection`).
  - Geçmişte reklamlar videolarla aynı listede, "Reklam" rozetiyle.
  - Alt sekme çubuğu beş sekme: Kuyruk · Reklamlar · Yükle · Geçmiş · Ayarlar.

### V13 — Çok platform (YouTube Shorts + TikTok) 🟡 — belge: [`V13-coklu-platform.md`](V13-coklu-platform.md) · K37
Instagram bugünkü gibi sürer. YouTube ve TikTok aynı havuzdan, aynı gün farklı
video alır ve ~150 videoluk arşivi (zaten Instagram'da) eritir. Sıra:
0 elle başvurular (Google denetimi, TikTok denetimi) → V13a veri modeli +
seçim algoritması (🟡 commit edildi, push/PR bekliyor) → V13b YouTube → V13c arşiv → V13d TikTok.

## Uçtan uca doğrulama senaryosu (V5)

1. Portaldan 3 video yükle → caption'lar birkaç dakikada hazır.
2. Sırayı değiştir.
3. Slotu 10 dk sonraya al:
   - onay açık, onaylı video yok → yayın yok, "onaylı video yok" e-postası;
   - bir videoyu onayla → sonraki slotta o yayınlanır, başarı e-postası.
4. Onayı kapat → sıradaki video kendiliğinden yayınlanır, e-posta gelir.
5. Hata yolu (test hesabında token'ı geçersiz kıl) → hata e-postası, video
   kuyrukta "hata" rozetiyle kalır.
