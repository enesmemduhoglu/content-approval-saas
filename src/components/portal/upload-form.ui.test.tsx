// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));

// Kare çıkarma gerçek bir <video> ister; jsdom'da yok. Konu akışın ne zaman
// başladığı, kareler değil.
const extractFrames = vi.fn();
const putWithProgress = vi.fn();
vi.mock("@/lib/frames-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/frames-client")>()),
  extractFrames: (...args: unknown[]) => extractFrames(...args),
  putWithProgress: (...args: unknown[]) => putWithProgress(...args),
}));
vi.mock("@/lib/upload-resume-store", () => ({
  loadResume: async () => null,
  saveResume: async () => undefined,
  deleteResume: async () => undefined,
  pruneResume: async () => undefined,
}));

import { UploadForm, fileSize } from "./upload-form";
import { fileProblem, videoType } from "./use-video-upload";

const fetchMock = vi.fn();

beforeEach(() => {
  refresh.mockReset();
  extractFrames.mockReset().mockResolvedValue({ probe: null, frames: [] });
  putWithProgress.mockReset().mockResolvedValue(undefined);
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url === "/api/portal/upload") {
      return Response.json({
        items: [{ postId: "p1", multipart: false, videoPutUrl: "https://r2/put", framePutUrls: [] }],
      });
    }
    return Response.json({ ok: true });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function pickVideo(name = "ders.mp4") {
  pickFiles([new File(["x"], name, { type: "video/mp4" })]);
}

function pickFiles(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files } });
}

function uploadBody(): { files: { contentType: string; size: number }[] } {
  const call = fetchMock.mock.calls.find(([url]) => url === "/api/portal/upload");
  return JSON.parse((call![1] as RequestInit).body as string);
}

describe("videoType / fileProblem / fileSize", () => {
  const file = (name: string, type: string, size = 10) => new File(["x".repeat(size)], name, { type });

  it("izinli tip olduğu gibi kalır; boş ya da genel tip uzantıdan tamamlanır", () => {
    expect(videoType(file("a.mp4", "video/mp4"))).toBe("video/mp4");
    expect(videoType(file("a.MOV", ""))).toBe("video/quicktime");
    // 2026-09-28 analizi: bazı tarayıcılar .mov'u octet-stream veriyor.
    expect(videoType(file("IMG_1.MOV", "application/octet-stream"))).toBe("video/quicktime");
    expect(videoType(file("klip.m4v", "video/x-m4v"))).toBe("video/mp4");
    expect(videoType(file("notlar.txt", "text/plain"))).toBe("text/plain");
  });

  it("fileProblem sunucunun kuralını seçimde uygular", () => {
    expect(fileProblem(file("a.mp4", "video/mp4"))).toBeNull();
    expect(fileProblem(file("IMG_1.MOV", "application/octet-stream"))).toBeNull();
    expect(fileProblem(file("notlar.txt", "text/plain"))).toMatch(/MP4 ya da MOV/);
    expect(fileProblem(file("bos.mp4", "video/mp4", 0))).toMatch(/boş/);
    const big = file("buyuk.mp4", "video/mp4");
    Object.defineProperty(big, "size", { value: 301 * 1024 * 1024 });
    expect(fileProblem(big)).toMatch(/300 MB/);
  });

  it("fileSize: 1 MB altı KB, küçükte bir ondalık, büyükte tam sayı", () => {
    expect(fileSize(50 * 1024)).toBe("50 KB");
    expect(fileSize(5.5 * 1024 * 1024)).toBe("5,5 MB");
    expect(fileSize(70 * 1024 * 1024 + 1)).toBe("70 MB");
  });
});

describe("UploadForm — dosya türü ve toplu seçim", () => {
  it("octet-stream gelen .mov video/quicktime olarak başlatılır ve yüklenir", async () => {
    render(<UploadForm />);
    pickFiles([new File(["x"], "IMG_1420.MOV", { type: "application/octet-stream" })]);
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    expect(uploadBody().files[0].contentType).toBe("video/quicktime");
    expect(putWithProgress).toHaveBeenCalledWith("https://r2/put", expect.any(File), "video/quicktime", expect.anything());
  });

  it("desteklenmeyen dosya yalnızca kendi satırında hata verir, diğerleri yüklenir", async () => {
    render(<UploadForm />);
    pickFiles([
      new File(["x"], "notlar.txt", { type: "text/plain" }),
      new File(["x"], "ders.mp4", { type: "video/mp4" }),
    ]);
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    expect(screen.getByText(/Yüklenemedi: Bu dosya yüklenemiyor/)).toBeTruthy();
    expect(uploadBody().files).toEqual([{ contentType: "video/mp4", size: 1, name: "ders.mp4" }]);
    // Uygunsuz dosya ölçülmez bile: iki çağrı da mp4'ün (ölçüm + kareler).
    expect(extractFrames).toHaveBeenCalledTimes(2);
    expect(extractFrames.mock.calls.every(([file]) => (file as File).name === "ders.mp4")).toBe(true);
  });

  it("seçimde yalnızca ölçülür (kare çözülmez); kareler yükleme sırası gelince çıkarılır", async () => {
    render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    const measure = extractFrames.mock.calls[0][1] as { stopIf: (p: unknown) => boolean };
    expect(measure.stopIf({ duration: 30, width: 720, height: 1280 })).toBe(true);
    expect(extractFrames.mock.calls[1][1]).toBeUndefined();
  });

  it("bellek: sonraki videonun kareleri, öncekinin yüklemesi bitmeden çıkarılmaz", async () => {
    const events: string[] = [];
    extractFrames.mockImplementation(async (file: File, opts?: { stopIf?: unknown }) => {
      events.push(`${opts?.stopIf ? "ölç" : "kare"}:${file.name}`);
      return { probe: { duration: 20, width: 720, height: 1280 }, frames: [] };
    });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/portal/upload") {
        const count = JSON.parse(init!.body as string).files.length;
        return Response.json({
          items: Array.from({ length: count }, (_, i) => ({
            postId: `p${i}`,
            multipart: false,
            videoPutUrl: `https://r2/put/${i}`,
            framePutUrls: [],
          })),
        });
      }
      if (url.endsWith("/complete")) events.push(`tamam:${url}`);
      return Response.json({ ok: true });
    });
    render(<UploadForm />);
    pickFiles(["a.mp4", "b.mp4", "c.mp4"].map((n) => new File(["x"], n, { type: "video/mp4" })));
    await waitFor(() => expect(screen.getAllByText("Kuyruğa eklendi · caption hazırlanıyor")).toHaveLength(3));
    expect(events).toEqual([
      "ölç:a.mp4",
      "ölç:b.mp4",
      "ölç:c.mp4",
      "kare:a.mp4",
      "tamam:/api/portal/videos/p0/complete",
      "kare:b.mp4",
      "tamam:/api/portal/videos/p1/complete",
      "kare:c.mp4",
      "tamam:/api/portal/videos/p2/complete",
    ]);
  });

  it("kare çıkarıldıysa kartta ilk kare önizleme olarak görünür", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === "/api/portal/upload"
        ? Response.json({
            items: [
              { postId: "p1", multipart: false, videoPutUrl: "https://r2/put", framePutUrls: ["https://r2/frame/0"] },
            ],
          })
        : Response.json({ ok: true })
    );
    extractFrames.mockResolvedValue({
      probe: { duration: 20, width: 720, height: 1280 },
      frames: [new Blob(["jpeg"], { type: "image/jpeg" })],
    });
    const { container } = render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    const img = container.querySelector<HTMLImageElement>("img.p-ucard-thumb");
    expect(img?.getAttribute("src")).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe("UploadForm — seçim = yükleme", () => {
  it("ayrı bir 'Yükle' düğmesi yok", () => {
    render(<UploadForm />);
    expect(screen.queryByRole("button", { name: /yükle/i })).toBeNull();
  });

  it("galeriden seçilen video düğmeye basmadan yüklenip kuyruğa eklenir", async () => {
    render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    expect(extractFrames).toHaveBeenCalledTimes(2); // ölçüm + kareler
    expect(putWithProgress).toHaveBeenCalledWith("https://r2/put", expect.any(File), "video/mp4", expect.anything());
    expect(fetchMock).toHaveBeenCalledWith("/api/portal/videos/p1/complete", expect.anything());
    expect(refresh).toHaveBeenCalled();
  });

  it("uygunsuz video seçilince yükleme başlamaz, hata kartta görünür", async () => {
    extractFrames.mockResolvedValue({ probe: { duration: 10, width: 1920, height: 1080 }, frames: [] });
    render(<UploadForm />);
    pickVideo("yatay.mp4");
    await screen.findByText(/Video yatay/);
    expect(fetchMock).not.toHaveBeenCalledWith("/api/portal/upload", expect.anything());
  });

  it("yükleme sürerken seçici kapalı — ikinci seçim aynı videoyu iki kez eklemesin", async () => {
    let release!: () => void;
    extractFrames.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ probe: null, frames: [] });
      })
    );
    render(<UploadForm />);
    pickVideo();
    await waitFor(() =>
      expect(document.querySelector<HTMLInputElement>('input[type="file"]')!.disabled).toBe(true)
    );
    expect(screen.getByText("Yükleniyor…")).toBeTruthy();
    release();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
  });
});

describe("UploadForm — kare raporu", () => {
  const frameUrls = Array.from({ length: 6 }, (_, i) => `https://r2/frame/${i}`);
  const sixFrames = () => Array.from({ length: 6 }, () => new Blob(["j"], { type: "image/jpeg" }));

  function withFrameUrls() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/portal/upload") {
        return Response.json({
          items: [{ postId: "p1", multipart: false, videoPutUrl: "https://r2/put", framePutUrls: frameUrls }],
        });
      }
      return Response.json({ ok: true });
    });
  }

  function completeBody(): unknown {
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/portal/videos/p1/complete");
    return JSON.parse((call![1] as RequestInit).body as string);
  }

  it("complete gövdesi kare raporunu taşır; kare yoksa not görünür", async () => {
    render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    expect(completeBody()).toEqual({ frames: { extracted: 0, uploadFailed: 0 } });
    expect(screen.getByText(/Kare çıkarılamadı/)).toBeTruthy();
  });

  it("zaman aşımıyla çıkarılamayan kareler yükleme sırasında bir kez daha denenir", async () => {
    withFrameUrls();
    extractFrames
      .mockResolvedValueOnce({ probe: null, frames: [], error: "seek-timeout" })
      .mockResolvedValueOnce({ probe: { duration: 20, width: 720, height: 1280 }, frames: sixFrames() });
    render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    expect(extractFrames).toHaveBeenCalledTimes(2);
    expect(putWithProgress).toHaveBeenCalledWith(frameUrls[0], expect.any(Blob), "image/jpeg");
    expect(completeBody()).toEqual({ frames: { extracted: 6, uploadFailed: 0 } });
    expect(screen.queryByText(/Kare çıkarılamadı/)).toBeNull();
  });

  it("codec hatası yeniden denenmez; neden rapora yazılır", async () => {
    extractFrames.mockResolvedValue({ probe: null, frames: [], error: "decode" });
    render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    expect(extractFrames).toHaveBeenCalledTimes(2); // ölçüm + tek kare denemesi, yeniden deneme yok
    expect(completeBody()).toEqual({ frames: { extracted: 0, uploadFailed: 0, error: "decode" } });
  });

  it("yüklenemeyen kare yutulmaz, rapora sayılır", async () => {
    withFrameUrls();
    extractFrames.mockResolvedValue({ probe: { duration: 20, width: 720, height: 1280 }, frames: sixFrames() });
    putWithProgress.mockImplementation(async (url: string) => {
      if (url === frameUrls[3]) throw new Error("Yükleme reddedildi (403)");
    });
    render(<UploadForm />);
    pickVideo();
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor", undefined, { timeout: 3000 });
    // 6 kare + 1 yeniden deneme + video
    expect(putWithProgress).toHaveBeenCalledTimes(8);
    expect(completeBody()).toEqual({ frames: { extracted: 6, uploadFailed: 1 } });
  });
});

describe("UploadForm — aynı video uyarısı", () => {
  const twin = { id: "eski1", createdAt: "2026-09-26T10:00:00.000Z", where: "queue", position: 3 };
  let uploadCalls: { files: { name?: string }[] }[];

  function mockServer(matches: unknown[] | "fail") {
    uploadCalls = [];
    let seq = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/portal/upload/check") {
        return matches === "fail" ? new Response("{}", { status: 500 }) : Response.json({ matches });
      }
      if (url === "/api/portal/upload") {
        const body = JSON.parse(init!.body as string);
        uploadCalls.push(body);
        return Response.json({
          items: body.files.map(() => ({
            postId: `p${++seq}`,
            multipart: false,
            videoPutUrl: "https://r2/put",
            framePutUrls: [],
          })),
        });
      }
      return Response.json({ ok: true });
    });
  }

  const two = () => [
    new File(["aaaa"], "IMG_2041.MOV", { type: "video/quicktime" }),
    new File(["bb"], "IMG_2044.MOV", { type: "video/quicktime" }),
  ];

  it("eşi olan dosya sorulur, diğeri beklemeden yüklenir", async () => {
    mockServer([twin, null]);
    render(<UploadForm />);
    pickFiles(two());

    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");
    const checkCall = fetchMock.mock.calls.find(([url]) => url === "/api/portal/upload/check")!;
    expect(JSON.parse((checkCall[1] as RequestInit).body as string)).toEqual({
      target: "queue",
      files: [
        { size: 4, name: "IMG_2041.MOV" },
        { size: 2, name: "IMG_2044.MOV" },
      ],
    });
    expect(uploadCalls.map((c) => c.files.map((f) => f.name))).toEqual([["IMG_2044.MOV"]]);
    expect(screen.getByText("Bu video zaten yüklenmiş olabilir")).toBeTruthy();
    expect(screen.getByText(/26 Eylül tarihinde yüklenmiş/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Kuyrukta 3." }).getAttribute("href")).toBe("/portal/video/eski1");
  });

  it("'Yine de yükle' dosyayı sıraya koyar ve yükler", async () => {
    mockServer([twin, null]);
    render(<UploadForm />);
    pickFiles(two());
    await screen.findByText("Kuyruğa eklendi · caption hazırlanıyor");

    fireEvent.click(screen.getByRole("button", { name: "Yine de yükle" }));
    await waitFor(() => expect(screen.getAllByText("Kuyruğa eklendi · caption hazırlanıyor")).toHaveLength(2));
    expect(uploadCalls.map((c) => c.files.map((f) => f.name))).toEqual([["IMG_2044.MOV"], ["IMG_2041.MOV"]]);
    expect(screen.queryByText("Bu video zaten yüklenmiş olabilir")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("'Yükleme' atlar (istek yok); 'Geri al' yeniden sorar", async () => {
    mockServer([twin]);
    render(<UploadForm />);
    pickFiles([two()[0]]);
    await screen.findByText("Bu video zaten yüklenmiş olabilir");

    fireEvent.click(screen.getByRole("button", { name: "Yükleme" }));
    expect(screen.getByText("Yüklenmedi · zaten kuyrukta")).toBeTruthy();
    expect(uploadCalls).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Geri al" }));
    expect(screen.getByText("Bu video zaten yüklenmiş olabilir")).toBeTruthy();
    // Karar beklerken yükleme "sürüyor" sayılmaz: yeni seçim yapılabilir.
    expect(document.querySelector<HTMLInputElement>('input[type="file"]')!.disabled).toBe(false);
  });

  it("kontrol başarısızsa yükleme durmaz (uyarı bir kolaylık, kapı değil)", async () => {
    mockServer("fail");
    render(<UploadForm />);
    pickFiles(two());
    await waitFor(() => expect(screen.getAllByText("Kuyruğa eklendi · caption hazırlanıyor")).toHaveLength(2));
    expect(uploadCalls[0].files).toHaveLength(2);
  });
});

describe("UploadForm — kuyruğa / arşive (V13c)", () => {
  it("varsayılan kuyruk; 'Arşive' seçilince istek arşiv hedefiyle gider ve kart arşivi söyler", async () => {
    render(<UploadForm archiveRoom={64} />);
    expect(screen.getByRole("radio", { name: /Kuyruğa/ })).toHaveProperty("checked", true);
    expect(screen.queryByText(/Arşive yaklaşık/)).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /Arşive/ }));
    expect(screen.getByText(/Arşive yaklaşık 64 video sığar/)).toBeTruthy();
    pickVideo();

    await screen.findByText("Arşive eklendi · caption hazırlanıyor");
    expect(uploadBody()).toMatchObject({ target: "archive" });
    expect(screen.getByRole("link", { name: "Arşive git" }).getAttribute("href")).toBe("/portal?sekme=arsiv");
  });

  it("?hedef=arsiv ile açılınca arşiv seçili gelir", () => {
    render(<UploadForm initialDestination="archive" archiveRoom={0} />);
    expect(screen.getByRole("radio", { name: /Arşive/ })).toHaveProperty("checked", true);
    expect(screen.getByText(/Arşiv alanı dolu/)).toBeTruthy();
  });
});
