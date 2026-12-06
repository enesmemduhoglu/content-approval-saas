-- V13 (K37) — çok platform temeli. Hepsi toplayıcı: yeni tablolar, varsayılanlı
-- ya da nullable kolonlar; SlotRun UNIQUE'i genişliyor (eski satırlar `instagram`).

-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('instagram', 'youtube', 'tiktok');

-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('claimed', 'uploading', 'published', 'failed', 'failed_permanent');

-- CreateEnum
CREATE TYPE "ChannelStatus" AS ENUM ('connected', 'revoked');

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "archivePosition" DOUBLE PRECISION,
ADD COLUMN     "isArchive" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "youtubeTitle" TEXT;

-- AlterTable
ALTER TABLE "SlotRun" ADD COLUMN     "platform" "Platform" NOT NULL DEFAULT 'instagram';

-- CreateTable
CREATE TABLE "PostPublication" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "status" "PublicationStatus" NOT NULL DEFAULT 'claimed',
    "slotAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "externalId" TEXT,
    "uploadUri" TEXT,
    "publishedAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostPublication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientChannel" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "refreshToken" TEXT,
    "externalAccountId" TEXT,
    "displayName" TEXT,
    "status" "ChannelStatus" NOT NULL DEFAULT 'connected',
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ClientChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformSchedule" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "slots" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OAuthState" (
    "stateHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "codeVerifier" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OAuthState_pkey" PRIMARY KEY ("stateHash")
);

-- CreateIndex
CREATE INDEX "PostPublication_clientId_status_idx" ON "PostPublication"("clientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PostPublication_postId_platform_key" ON "PostPublication"("postId", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "ClientChannel_clientId_platform_key" ON "ClientChannel"("clientId", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformSchedule_clientId_platform_key" ON "PlatformSchedule"("clientId", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "SlotRun_clientId_slotAt_kind_platform_key" ON "SlotRun"("clientId", "slotAt", "kind", "platform");

-- Eski UNIQUE, yenisi kurulduktan SONRA düşer: arada slot sahiplenme
-- (claimSlotRun, P2002) hakemsiz kalmasın. Yeni kısıt bir sütun fazlasıyla
-- eskisinden gevşek: mevcut satırlarla çakışamaz.
DROP INDEX "SlotRun_clientId_slotAt_kind_key";

-- AddForeignKey
ALTER TABLE "PostPublication" ADD CONSTRAINT "PostPublication_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostPublication" ADD CONSTRAINT "PostPublication_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientChannel" ADD CONSTRAINT "ClientChannel_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformSchedule" ADD CONSTRAINT "PlatformSchedule_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OAuthState" ADD CONSTRAINT "OAuthState_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

