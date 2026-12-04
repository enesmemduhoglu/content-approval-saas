import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";
import { summarizeWebhook, verifyMetaSignature } from "@/lib/instagram-webhook";

// DB'ye dokunmayan uç: resetDb gerekmiyor. Env her testte açıkça kuruluyor ki
// "sır boşsa uç kapalı" dalı diğer testlerin ayarından etkilenmesin.

const SECRET = "ig-app-secret-test";
const VERIFY = "dogrulama-tokeni";
const URL_BASE = "https://portal.example.test/api/webhooks/instagram";

function sign(body: string, secret = SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

function post(body: string, signature?: string | null): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature) headers["x-hub-signature-256"] = signature;
  return new Request(URL_BASE, { method: "POST", headers, body });
}

const dmPayload = {
  object: "instagram",
  entry: [
    {
      id: "17841400000000001",
      time: 1,
      messaging: [
        {
          sender: { id: "999" },
          recipient: { id: "17841400000000001" },
          timestamp: 1,
          message: { mid: "m1", text: "ders almak istiyorum" },
        },
      ],
    },
  ],
};

beforeEach(() => {
  vi.stubEnv("INSTAGRAM_APP_SECRET", SECRET);
  vi.stubEnv("INSTAGRAM_WEBHOOK_VERIFY_TOKEN", VERIFY);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/webhooks/instagram (abonelik doğrulaması)", () => {
  it("doğru token'la challenge'ı düz metin döner", async () => {
    const res = await GET(
      new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=12345`)
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });

  it("yanlış token'da 403", async () => {
    const res = await GET(
      new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=yanlis&hub.challenge=12345`)
    );
    expect(res.status).toBe(403);
  });

  it("mode subscribe değilse 403", async () => {
    const res = await GET(
      new Request(`${URL_BASE}?hub.mode=unsubscribe&hub.verify_token=${VERIFY}&hub.challenge=1`)
    );
    expect(res.status).toBe(403);
  });

  it("verify token env'i boşsa uç kapalı (401)", async () => {
    vi.stubEnv("INSTAGRAM_WEBHOOK_VERIFY_TOKEN", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET(
      new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`)
    );
    expect(res.status).toBe(401);
  });
});

describe("POST /api/webhooks/instagram", () => {
  it("geçerli imzalı DM'i kabul eder ve metinsiz özet loglar", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const body = JSON.stringify(dmPayload);

    const res = await POST(post(body, sign(body)));

    expect(res.status).toBe(200);
    expect(info).toHaveBeenCalledTimes(1);
    const logged = info.mock.calls[0].join(" ");
    expect(logged).toContain('"kind":"text"');
    expect(logged).toContain("17841400000000001");
    // Kişisel veri loga girmez: ne metin ne gönderen kimliği.
    expect(logged).not.toContain("ders almak");
    expect(logged).not.toContain('"999"');
  });

  it("imzasız istekte 401", async () => {
    const body = JSON.stringify(dmPayload);
    const res = await POST(post(body, null));
    expect(res.status).toBe(401);
  });

  it("başka sırla imzalanmış istekte 401", async () => {
    const body = JSON.stringify(dmPayload);
    const res = await POST(post(body, sign(body, "baska-sir")));
    expect(res.status).toBe(401);
  });

  it("imza doğru ama gövde değiştirilmişse 401", async () => {
    const body = JSON.stringify(dmPayload);
    const tampered = body.replace("ders", "DERS");
    const res = await POST(post(tampered, sign(body)));
    expect(res.status).toBe(401);
  });

  it("uygulama sırrı env'de yoksa uç kapalı (401)", async () => {
    vi.stubEnv("INSTAGRAM_APP_SECRET", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const body = JSON.stringify(dmPayload);
    const res = await POST(post(body, sign(body)));
    expect(res.status).toBe(401);
  });

  it("imzalı ama JSON olmayan gövdede 400", async () => {
    const body = "json-degil";
    const res = await POST(post(body, sign(body)));
    expect(res.status).toBe(400);
  });
});

describe("verifyMetaSignature", () => {
  it("büyük harfli hex'i de kabul eder", () => {
    const body = "{}";
    expect(verifyMetaSignature(body, sign(body).toUpperCase().replace("SHA256=", "sha256="), SECRET)).toBe(true);
  });

  it("sha256= öneki olmayan başlığı reddeder", () => {
    const body = "{}";
    expect(verifyMetaSignature(body, sign(body).slice("sha256=".length), SECRET)).toBe(false);
  });
});

describe("summarizeWebhook", () => {
  const entry = (messaging: unknown[]) => ({
    object: "instagram",
    entry: [{ id: "acc", time: 1, messaging }],
  });

  it("yankıyı (bizim gönderdiğimiz mesaj) her şeyden önce ayırır", () => {
    const [s] = summarizeWebhook(entry([{ message: { text: "x", is_echo: true } }]));
    expect(s.kind).toBe("echo");
  });

  it("hikâye cevabını reply_to.story'den tanır", () => {
    const [s] = summarizeWebhook(
      entry([{ message: { text: "harika", reply_to: { story: { id: "s1", url: "u" } } } }])
    );
    expect(s).toEqual({ accountId: "acc", kind: "story_reply", textLength: 6 });
  });

  it("hikâyede bahsedilmeyi ek türünden tanır", () => {
    const [s] = summarizeWebhook(
      entry([{ message: { attachments: [{ type: "story_mention", payload: {} }] } }])
    );
    expect(s.kind).toBe("story_mention");
  });

  it("metinsiz eki attachment sayar", () => {
    const [s] = summarizeWebhook(entry([{ message: { attachments: [{ type: "image" }] } }]));
    expect(s.kind).toBe("attachment");
  });

  it("tepki, okundu ve postback'i ayırır", () => {
    const kinds = summarizeWebhook(
      entry([{ reaction: { action: "react" } }, { read: { mid: "m" } }, { postback: { payload: "p" } }])
    ).map((s) => s.kind);
    expect(kinds).toEqual(["reaction", "read", "postback"]);
  });

  it("yorum değişikliğini comment olarak özetler", () => {
    const [s] = summarizeWebhook({
      object: "instagram",
      entry: [{ id: "acc", time: 1, changes: [{ field: "comments", value: { text: "ders", id: "c1" } }] }],
    });
    expect(s).toEqual({ accountId: "acc", kind: "comment", textLength: 4 });
  });

  it("tanınmayan şekilde throw etmez", () => {
    expect(summarizeWebhook(null)).toEqual([]);
    expect(summarizeWebhook({ entry: "x" })).toEqual([]);
    expect(summarizeWebhook(entry([{ bilinmeyen: true }]))[0].kind).toBe("other");
  });
});
