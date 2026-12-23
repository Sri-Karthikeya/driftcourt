import { readFile } from "node:fs/promises";
import { createRedactor } from "../../security.js";
import type { DeliveryReceiptSummary, GeneratedDawnBrief } from "../../report/dawn-brief.js";
import type { NotificationAdapter } from "../types.js";

export const telegramAdapter: NotificationAdapter = {
  id: "telegram",
  status: "mock-tested",
  capabilities: { text: true, fileUpload: true, richFormatting: false },
  validate(env) {
    const token = env.DRIFTCOURT_TELEGRAM_BOT_TOKEN?.trim();
    const chatId = env.DRIFTCOURT_TELEGRAM_CHAT_ID?.trim();
    if (!token) return { ok: false, reason: "DRIFTCOURT_TELEGRAM_BOT_TOKEN is not set in environment or ~/.driftcourt/.env" };
    if (!chatId) return { ok: false, reason: "DRIFTCOURT_TELEGRAM_CHAT_ID is not set in environment or ~/.driftcourt/.env" };
    return { ok: true };
  },
  async send(brief: GeneratedDawnBrief, env, ctx): Promise<DeliveryReceiptSummary> {
    const token = env.DRIFTCOURT_TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = env.DRIFTCOURT_TELEGRAM_CHAT_ID?.trim() ?? "";
    let apiBase = env.DRIFTCOURT_TELEGRAM_API_BASE?.trim() || "https://api.telegram.org";
    while (apiBase.endsWith("/")) apiBase = apiBase.slice(0, -1);
    const redact = createRedactor([token].filter(Boolean));
    const validation = this.validate(env);
    if (!validation.ok) {
      return { channel: "telegram", status: "skipped", idempotencyKey: ctx.idempotencyKey, error: validation.reason ?? "invalid config", deliveredAt: new Date().toISOString() };
    }
    const f = brief.facts;
    const text = [
      `DriftCourt — The Dawn Brief (${f.overall})`,
      `Run: ${f.runId} | Cluster: ${f.clusterContext} | Elapsed: ${f.elapsedHuman}`,
      "",
      f.agentNotes.observer,
      f.agentNotes.investigator,
      f.agentNotes.steward,
      "",
      `Next move: ${f.nextMove}`,
    ].join("\n").slice(0, 4000);

    try {
      const msgResp = await fetch(`${apiBase}/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(ctx.timeoutMs ?? 15_000),
      });
      if (!msgResp.ok) {
        return { channel: "telegram", status: "failed", idempotencyKey: ctx.idempotencyKey, error: `sendMessage HTTP ${msgResp.status}`, deliveredAt: new Date().toISOString() };
      }
      const msgJson = await msgResp.json().catch(() => ({})) as { result?: { message_id?: number } };
      const htmlBytes = await readFile(brief.htmlPath);
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("document", new Blob([htmlBytes], { type: "text/html" }), "dawn-brief.html");
      form.append("caption", `DriftCourt Dawn Brief (${f.runId})`);
      await fetch(`${apiBase}/bot${token}/sendDocument`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(ctx.timeoutMs ?? 15_000),
      }).catch(() => undefined);
      const missed: string[] = [];
      for (const note of brief.voiceNotes ?? []) {
        if (!note.audioPath) continue;
        const voice = new FormData();
        voice.append("chat_id", chatId);
        voice.append("voice", new Blob([await readFile(note.audioPath)], { type: "audio/ogg" }), `voice-${note.id}.ogg`);
        voice.append("caption", note.name);
        const sent = await fetch(`${apiBase}/bot${token}/sendVoice`, { method: "POST", body: voice, signal: AbortSignal.timeout(ctx.timeoutMs ?? 15_000) }).catch(() => undefined);
        if (!sent?.ok) missed.push(note.name);
      }
      return {
        ...(missed.length ? { error: `voice notes not delivered: ${missed.join(", ")}` } : {}),
        channel: "telegram",
        status: "sent",
        idempotencyKey: ctx.idempotencyKey,
        ...(msgJson.result?.message_id !== undefined ? { messageId: String(msgJson.result.message_id) } : {}),
        deliveredAt: new Date().toISOString(),
      };
    } catch (error) {
      return { channel: "telegram", status: "failed", idempotencyKey: ctx.idempotencyKey, error: redact(error instanceof Error ? error.message : String(error)), deliveredAt: new Date().toISOString() };
    }
  },
};
