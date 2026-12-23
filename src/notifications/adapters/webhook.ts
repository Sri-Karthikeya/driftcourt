import { createHmac } from "node:crypto";
import { createRedactor } from "../../security.js";
import type { DeliveryReceiptSummary, GeneratedDawnBrief } from "../../report/dawn-brief.js";
import type { NotificationAdapter } from "../types.js";

export const webhookAdapter: NotificationAdapter = {
  id: "webhook",
  status: "mock-tested",
  capabilities: { text: true, fileUpload: false, richFormatting: true },
  validate(env) {
    const url = env.DRIFTCOURT_WEBHOOK_URL?.trim();
    if (!url) return { ok: false, reason: "DRIFTCOURT_WEBHOOK_URL is not set in environment or ~/.driftcourt/.env" };
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, reason: "Webhook URL must use https or http" };
      return { ok: true };
    } catch {
      return { ok: false, reason: "DRIFTCOURT_WEBHOOK_URL is not a valid URL" };
    }
  },
  async send(brief: GeneratedDawnBrief, env, ctx): Promise<DeliveryReceiptSummary> {
    const url = env.DRIFTCOURT_WEBHOOK_URL?.trim() ?? "";
    const secret = env.DRIFTCOURT_WEBHOOK_SECRET?.trim();
    const redact = createRedactor([url, secret ?? ""].filter(Boolean));
    const validation = this.validate(env);
    if (!validation.ok) {
      return { channel: "webhook", status: "skipped", idempotencyKey: ctx.idempotencyKey, error: validation.reason ?? "invalid config", deliveredAt: new Date().toISOString() };
    }
    const body = JSON.stringify({
      protocol: "driftcourt/notification/v1",
      idempotencyKey: ctx.idempotencyKey,
      facts: brief.facts,
      markdown: brief.markdown,
    });
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-driftcourt-idempotency-key": ctx.idempotencyKey,
    };
    if (secret) {
      const sig = createHmac("sha256", secret).update(body).digest("hex");
      headers["x-driftcourt-signature-256"] = `sha256=${sig}`;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(ctx.timeoutMs ?? 15_000),
      });
      if (!response.ok) {
        return { channel: "webhook", status: "failed", idempotencyKey: ctx.idempotencyKey, error: `HTTP ${response.status}`, deliveredAt: new Date().toISOString() };
      }
      return { channel: "webhook", status: "sent", idempotencyKey: ctx.idempotencyKey, messageId: `http-${response.status}`, deliveredAt: new Date().toISOString() };
    } catch (error) {
      return { channel: "webhook", status: "failed", idempotencyKey: ctx.idempotencyKey, error: redact(error instanceof Error ? error.message : String(error)), deliveredAt: new Date().toISOString() };
    }
  },
};
