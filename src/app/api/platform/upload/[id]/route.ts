import { NextResponse } from "next/server";
import { authorizeQueueRequest } from "@/lib/qstash";
import { runPlatformUpload } from "@/lib/platform-upload";

/**
 * V13b — YouTube/TikTok yükleme işçisi. Yalnızca QStash (imzalı) ya da
 * `Bearer CRON_SECRET`. 300 sn: video parça parça gönderiliyor; tick'in 60
 * sn'lik varsayımları bu fonksiyona taşınmasın diye ayrı uç (V13 §2).
 *
 * Yanıt yalnızca sonucun adını taşır (QStash loglarına müşteri verisi düşmesin).
 * `retry` 503 döner: QStash kendi tekrarını (`retries: 3`) yapsın.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: RouteParams) {
  const rawBody = await request.text();
  if (!(await authorizeQueueRequest(request, rawBody))) {
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }
  const { id } = await params;
  const outcome = await runPlatformUpload(id);
  return NextResponse.json({ outcome }, { status: outcome === "retry" ? 503 : 200 });
}
