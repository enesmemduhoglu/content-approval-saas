import { createHmac } from "node:crypto";
import { secretsMatch } from "@/lib/api-key";

/**
 * Instagram webhook'u (Instagram Login) — imza doğrulama ve log özeti.
 *
 * Meta Business Suite'in otomasyonları kimin daha önce cevap aldığını tutmuyor
 * (anahtar sözcük kuralı "sohbet 15 dk sessizse" her seferinde yeniden
 * tetikleniyor); "kişi başına bir kez" garantisini kendimiz vermek için gelen
 * DM/yorumları bu uçtan alıyoruz. Bu dosya İLK adım: olayın gerçekten geldiğini
 * kanıtlamak. Cevap gönderme bir sonraki adımda eklenecek.
 */

/**
 * `X-Hub-Signature-256: sha256=<hex>` — ham gövdenin uygulama sırrıyla
 * HMAC-SHA256'sı. Sır Facebook uygulama sırrı DEĞİL, panelde "Instagram app
 * secret" olarak geçen ayrı değer (Instagram Login uygulaması onu kullanıyor).
 *
 * `rawBody` JSON'a çevrilmeden önce okunmuş metin olmalı: yeniden
 * serileştirilmiş JSON bayt bayt aynı olmaz ve imza tutmaz.
 */
export function verifyMetaSignature(
  rawBody: string,
  header: string | null,
  secret: string
): boolean {
  if (!header) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  // Uzunluk ve zamanlama sızıntısına karşı mevcut sabit zamanlı karşılaştırma.
  return secretsMatch(match[1].toLowerCase(), expected);
}

/**
 * Olayın türü. Sıralama önemli: yankı (`is_echo`) bizim gönderdiğimiz mesajın
 * geri bildirimi — ileride otomatik cevabın kendi kendini tetiklememesi için
 * her şeyden önce ayrılmalı. Hikâye cevabı da bir `message`, ayırt edici olan
 * `reply_to.story`.
 */
export type WebhookEventKind =
  | "echo"
  | "story_reply"
  | "story_mention"
  | "text"
  | "attachment"
  | "reaction"
  | "read"
  | "postback"
  | "comment"
  | "other";

export interface WebhookEventSummary {
  /** Olayın düştüğü Instagram hesabı (bizim müşterimizin IG kimliği). */
  accountId: string | null;
  kind: WebhookEventKind;
  /** Mesaj/yorum metninin uzunluğu — metnin kendisi loga girmez. */
  textLength: number | null;
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function textLength(v: unknown): number | null {
  return typeof v === "string" ? v.length : null;
}

function messagingKind(event: Json): { kind: WebhookEventKind; textLength: number | null } {
  const message = event.message;
  if (isObject(message)) {
    const len = textLength(message.text);
    if (message.is_echo === true) return { kind: "echo", textLength: len };
    if (isObject(message.reply_to) && isObject(message.reply_to.story)) {
      return { kind: "story_reply", textLength: len };
    }
    const attachments = asArray(message.attachments);
    if (attachments.some((a) => isObject(a) && a.type === "story_mention")) {
      return { kind: "story_mention", textLength: len };
    }
    if (len !== null) return { kind: "text", textLength: len };
    if (attachments.length > 0) return { kind: "attachment", textLength: null };
    return { kind: "other", textLength: null };
  }
  if (isObject(event.reaction)) return { kind: "reaction", textLength: null };
  if (isObject(event.read)) return { kind: "read", textLength: null };
  if (isObject(event.postback)) return { kind: "postback", textLength: null };
  return { kind: "other", textLength: null };
}

/**
 * Gövdeyi loglanabilir bir özete indirger. Gönderen kimliği ve metin BİLEREK
 * yok: bunlar müşterinin takipçilerine ait kişisel veri ve bu adımın sorusu
 * ("olay geliyor mu, hangi türde") için gerekmiyor.
 *
 * Gövdenin şekli Meta'nın elinde; bilinmeyen alanlarda throw etmek yerine
 * `other` döner ki yeni bir olay türü ucu düşürmesin.
 */
export function summarizeWebhook(payload: unknown): WebhookEventSummary[] {
  if (!isObject(payload)) return [];
  const out: WebhookEventSummary[] = [];
  for (const entry of asArray(payload.entry)) {
    if (!isObject(entry)) continue;
    const accountId = typeof entry.id === "string" ? entry.id : null;
    for (const event of asArray(entry.messaging)) {
      if (!isObject(event)) continue;
      out.push({ accountId, ...messagingKind(event) });
    }
    for (const change of asArray(entry.changes)) {
      if (!isObject(change)) continue;
      const value = isObject(change.value) ? change.value : {};
      out.push({
        accountId,
        kind: change.field === "comments" ? "comment" : "other",
        textLength: textLength(value.text),
      });
    }
  }
  return out;
}
