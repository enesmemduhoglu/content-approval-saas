-- V13b — YouTube/TikTok kendi günlerini alıyor (2026-12-07 kullanıcı kararı).
-- Yalnızca ekleme: eski kod kolonu tanımıyor, okumuyor. Var olan satırlar
-- (V13b canlıya çıkmadan yalnızca boş takvimler) varsayılanla "her gün" olur.

-- AlterTable
ALTER TABLE "PlatformSchedule" ADD COLUMN     "days" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5, 6, 7]::INTEGER[];
