import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/storage-r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage-r2")>();
  return {
    ...actual,
    r2Configured: vi.fn(() => true),
    signPutUrl: vi.fn(async (key: string) => `https://acc.r2.cloudflarestorage.com/put/${key}`),
    signGetUrl: vi.fn(async (key: string) => `https://acc.r2.cloudflarestorage.com/get/${key}`),
    signDisplayUrl: vi.fn(async (key: string) => `https://acc.r2.cloudflarestorage.com/get/${key}`),
    headObject: vi.fn(async () => ({ size: 1000, contentType: "video/mp4" })),
    deleteObject: vi.fn(async () => true),
    prefixUsage: vi.fn(async () => ({ totalBytes: 0, videoBytes: 0, videoCount: 0, frameBytes: 0 })),
  };
});
vi.mock("@/lib/qstash", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qstash")>()),
  enqueueCaption: vi.fn(async () => ({ queued: true, messageId: "m-1" })),
}));
vi.mock("@/lib/alerts", () => ({ sendAlert: vi.fn(async () => undefined) }));
vi.mock("@/lib/publish-post", () => ({ publishApprovedPost: vi.fn(), resumePublish: vi.fn() }));

import { db } from "@/lib/db";
import { getClientScopedDb } from "@/lib/client-scoped-db";
import { resetRateLimiter } from "@/lib/rate-limit";
import { deleteObject, prefixUsage } from "@/lib/storage-r2";
import { ARCHIVE_QUEUE_RESERVE_BYTES, STORAGE_QUOTA_BYTES } from "@/lib/storage-usage";
import { enqueueCaption } from "@/lib/qstash";
import { POSITION_STEP } from "@/lib/queue";
import { createAgency, createClient, resetDb } from "@tests/helpers/db";
import { createClientUser, createPortalPost, idParams, portalCookie, portalRequest } from "@tests/helpers/portal";

import { POST as upload } from "./upload/route";
import { POST as uploadCheck } from "./upload/check/route";
import { DELETE as deleteVideo, GET as getVideo, PATCH as patchVideo } from "./videos/[id]/route";
import { POST as completeVideo } from "./videos/[id]/complete/route";

let agencyId: string;
let clientId: string;
let cookie: string;

beforeEach(async () => {
  await resetDb();
  resetRateLimiter();
  vi.mocked(enqueueCaption).mockClear();
  vi.mocked(deleteObject).mockClear();
  vi.mocked(prefixUsage).mockReset();
  vi.mocked(prefixUsage).mockResolvedValue({ totalBytes: 0, videoBytes: 0, videoCount: 0, frameBytes: 0 });
  const agency = await createAgency();
  agencyId = agency.id;
  clientId = (await createClient(agency.id)).id;
  cookie = portalCookie(await createClientUser(clientId));
});

const post = (path: string, body?: unknown) => portalRequest(path, { method: "POST", cookie, body });
const patch = (id: string, body: unknown) =>
  patchVideo(portalRequest(`/api/portal/videos/${id}`, { method: "PATCH", cookie, body }), idParams(id));
const scoped = () => getClientScopedDb({ clientId, clientUserId: "u" } as never);
const usage = (totalBytes: number) => ({ totalBytes, videoBytes: totalBytes, videoCount: 10, frameBytes: 0 });
const file = (size = 10) => ({ contentType: "video/mp4", size });

/** Arşiv videosu, yüklemesi tamamlanmış (`createPortalPost` kuyruk videosu üretir). */
async function archiveVideo(position: number, over: Parameters<typeof createPortalPost>[2] = {}) {
  const row = await createPortalPost(agencyId, clientId, { queuePosition: null, ...over });
  return db.post.update({ where: { id: row.id }, data: { isArchive: true, archivePosition: position } });
}

describe("POST /api/portal/upload — hedef", () => {
  it("hedef yoksa kuyruk (eski PWA); arşiv hedefi işaretli taslak ve seçim sırasıyla konum yazar", async () => {
    expect((await upload(post("/api/portal/upload", { files: [file()] }))).status).toBe(201);
    const queued = await db.post.findFirstOrThrow({ where: { clientId } });
    expect(queued).toMatchObject({ isArchive: false, archivePosition: null });

    await archiveVideo(3 * POSITION_STEP);
    const res = await upload(post("/api/portal/upload", { target: "archive", files: [file(), file(20)] }));
    expect(res.status).toBe(201);
    const drafts = await db.post.findMany({
      where: { clientId, isArchive: true, status: "draft" },
      orderBy: { archivePosition: "asc" },
    });
    expect(drafts.map((d) => [d.sourceSize, d.archivePosition, d.queuePosition])).toEqual([
      [10, 4 * POSITION_STEP, null],
      [20, 5 * POSITION_STEP, null],
    ]);
  });

  it("bilinmeyen hedef 400 (field: target), taslak yazılmaz", async () => {
    const res = await upload(post("/api/portal/upload", { target: "instagram", files: [file()] }));
    expect(res.status).toBe(400);
    expect((await res.json()).field).toBe("target");
    expect(await db.post.count()).toBe(0);
  });

  it("arşiv kuyruğa 2 GB bırakır: aynı doluluk kuyrukta geçer, arşivde 403", async () => {
    const used = STORAGE_QUOTA_BYTES - ARCHIVE_QUEUE_RESERVE_BYTES - 5;
    vi.mocked(prefixUsage).mockResolvedValue(usage(used));
    const archive = await upload(post("/api/portal/upload", { target: "archive", files: [file()] }));
    expect(archive.status).toBe(403);
    expect((await archive.json()).error).toMatch(/arşiv/i);
    expect(await db.post.count()).toBe(0);

    const queue = await upload(post("/api/portal/upload", { target: "queue", files: [file()] }));
    expect(queue.status).toBe(201);
  });
});

describe("POST /api/portal/upload/check — arşiv", () => {
  it("arşiv yalnızca arşivle karşılaştırılır; kuyruk videosunun eşi sayılmaz", async () => {
    await createPortalPost(agencyId, clientId, {});
    await db.post.updateMany({ where: { clientId }, data: { sourceSize: 111 } });
    await archiveVideo(1);
    await db.post.updateMany({ where: { clientId, isArchive: true }, data: { sourceSize: 222 } });

    const res = await uploadCheck(
      post("/api/portal/upload/check", { target: "archive", files: [{ size: 111 }, { size: 222 }] })
    );
    const { matches } = await res.json();
    expect(matches[0]).toBeNull();
    expect(matches[1]).toMatchObject({ where: "archive" });
  });
});

describe("POST complete — arşiv taslağı", () => {
  it("kuyruğa girmez, pending olur ve caption kuyruğa atılır", async () => {
    await createPortalPost(agencyId, clientId, { queuePosition: 7.5 });
    const draft = await archiveVideo(POSITION_STEP, { status: "draft", captionStatus: "pending", frameKeys: [] });

    const res = await completeVideo(post(`/api/portal/videos/${draft.id}/complete`), idParams(draft.id));
    expect(res.status).toBe(200);
    expect(await db.post.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({
      status: "pending",
      queuePosition: null,
      isArchive: true,
      archivePosition: POSITION_STEP,
    });
    expect(enqueueCaption).toHaveBeenCalledWith(draft.id);
  });
});

describe("kapsam — arşiv kendi bölümünde", () => {
  it("kuyruk ve kuyruk dışı listeleri arşivi görmez; arşiv listesi yükleme sırasıyla", async () => {
    const queued = await createPortalPost(agencyId, clientId, {});
    const second = await archiveVideo(2);
    const first = await archiveVideo(1);
    await archiveVideo(3, { status: "draft" });

    const s = scoped();
    expect((await s.posts.listQueue()).map((v) => v.id)).toEqual([queued.id]);
    expect(await s.posts.listOutside()).toEqual([]);
    expect((await s.archive.list()).map((v) => v.id)).toEqual([first.id, second.id]);
  });

  it("Geçmiş, yalnız YouTube'a gitmiş kuyruk videosunu da gösterir", async () => {
    const yt = await createPortalPost(agencyId, clientId, {});
    await db.postPublication.create({
      data: { postId: yt.id, clientId, platform: "youtube", status: "published", slotAt: new Date(), publishedAt: new Date() },
    });
    expect((await scoped().posts.listHistory()).map((v) => v.id)).toEqual([yt.id]);
  });
});

describe("detay, silme, YouTube başlığı", () => {
  it("arşiv videosunun detayı açılır", async () => {
    const a = await archiveVideo(1);
    const res = await getVideo(portalRequest(`/api/portal/videos/${a.id}`, { cookie }), idParams(a.id));
    expect(res.status).toBe(200);
    expect((await res.json()).video).toMatchObject({ id: a.id, isArchive: true });
  });

  it("hiçbir yere gitmemiş arşiv videosu silinir; YouTube'a gitmiş olan 409", async () => {
    const fresh = await archiveVideo(1);
    const sent = await archiveVideo(2);
    await db.postPublication.create({
      data: { postId: sent.id, clientId, platform: "youtube", status: "published", slotAt: new Date(), publishedAt: new Date() },
    });
    const del = (id: string) =>
      deleteVideo(portalRequest(`/api/portal/videos/${id}`, { method: "DELETE", cookie }), idParams(id));

    expect((await del(fresh.id)).status).toBe(200);
    expect(await db.post.findUnique({ where: { id: fresh.id } })).toBeNull();
    expect(deleteObject).toHaveBeenCalled();
    expect((await del(sent.id)).status).toBe(409);
  });

  it("başlık yazılır, boş metin null olur; arşivde de çalışır", async () => {
    const a = await archiveVideo(1);
    expect((await patch(a.id, { youtubeTitle: "  Phrasal verbs:   get  " })).status).toBe(200);
    expect((await db.post.findUniqueOrThrow({ where: { id: a.id } })).youtubeTitle).toBe("Phrasal verbs: get");
    expect((await patch(a.id, { youtubeTitle: "" })).status).toBe(200);
    expect((await db.post.findUniqueOrThrow({ where: { id: a.id } })).youtubeTitle).toBeNull();
  });

  it("geçersiz başlık 400; YouTube'a yükleme başladıysa 409", async () => {
    const v = await createPortalPost(agencyId, clientId, {});
    expect((await patch(v.id, { youtubeTitle: "x".repeat(101) })).status).toBe(400);
    expect((await patch(v.id, { youtubeTitle: "a <b>" })).status).toBe(400);
    await db.postPublication.create({
      data: { postId: v.id, clientId, platform: "youtube", status: "uploading", slotAt: new Date() },
    });
    expect((await patch(v.id, { youtubeTitle: "Yeni" })).status).toBe(409);
  });

  it("arşiv videosunun caption'ı düzenlenir", async () => {
    const a = await archiveVideo(1);
    expect((await patch(a.id, { caption: "Yeni açıklama" })).status).toBe(200);
    expect((await db.post.findUniqueOrThrow({ where: { id: a.id } })).caption).toBe("Yeni açıklama");
  });

  it("başka müşterinin arşiv videosu 404", async () => {
    const other = await createClient((await createAgency()).id);
    const foreign = await createPortalPost(agencyId, other.id, { queuePosition: null });
    await db.post.update({ where: { id: foreign.id }, data: { isArchive: true, archivePosition: 1 } });
    const res = await getVideo(portalRequest(`/api/portal/videos/${foreign.id}`, { cookie }), idParams(foreign.id));
    expect(res.status).toBe(404);
    expect((await patch(foreign.id, { youtubeTitle: "x" })).status).toBe(404);
  });
});
