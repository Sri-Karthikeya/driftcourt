import { readFile } from "node:fs/promises";
import { createRedactor } from "../../security.js";
import type { DeliveryReceiptSummary, GeneratedDawnBrief } from "../../report/dawn-brief.js";
import type { NotificationAdapter } from "../types.js";

export const discordAdapter: NotificationAdapter = {
  id: "discord",
  status: "mock-tested",
  capabilities: { text: true, fileUpload: true, richFormatting: true },
  validate(env) {
    const url = env.DRIFTCOURT_DISCORD_WEBHOOK_URL?.trim();
    if (!url) return { ok: false, reason: "DRIFTCOURT_DISCORD_WEBHOOK_URL is not set in environment or ~/.driftcourt/.env" };
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, reason: "Discord webhook URL must use https or http" };
      return { ok: true };
    } catch {
      return { ok: false, reason: "DRIFTCOURT_DISCORD_WEBHOOK_URL is not a valid URL" };
    }
  },
  async send(brief: GeneratedDawnBrief, env, ctx): Promise<DeliveryReceiptSummary> {
    const url = env.DRIFTCOURT_DISCORD_WEBHOOK_URL?.trim() ?? "";
    const redact = createRedactor(url ? [url] : []);
    const validation = this.validate(env);
    if (!validation.ok) {
      return { channel: "discord", status: "skipped", idempotencyKey: ctx.idempotencyKey, error: validation.reason ?? "invalid config", deliveredAt: new Date().toISOString() };
    }
    const f = brief.facts;
    const content = [
      `**DriftCourt — The Dawn Brief** (${f.overall})`,
      `Run \`${f.runId}\` · Cluster \`${f.clusterContext}\` · Namespaces: ${f.namespaces.join(", ")} · Elapsed: ${f.elapsedHuman}`,
      `• ${f.agentNotes.observer}`,
      `• ${f.agentNotes.investigator}`,
      `• ${f.agentNotes.steward}`,
      `Next move: ${f.nextMove}`,
    ].join("\n").slice(0, 1950);

    try {
      const form = new FormData();
      form.append("payload_json", JSON.stringify({ content, username: "DriftCourt" }));
      const mdBytes = await readFile(brief.markdownPath);
      form.append("files[0]", new Blob([mdBytes], { type: "text/markdown" }), "dawn-brief.md");
      const htmlBytes = await readFile(brief.htmlPath);
      form.append("files[1]", new Blob([htmlBytes], { type: "text/html" }), "dawn-brief.html");
      for (const [index, note] of (brief.voiceNotes ?? []).filter((entry) => entry.audioPath).entries()) {
        form.append(`files[${index + 2}]`, new Blob([await readFile(note.audioPath as string)], { type: "audio/ogg" }), `voice-${note.id}.ogg`);
      }
      const response = await fetch(`${url}${url.includes("?") ? "&" : "?"}wait=true`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(ctx.timeoutMs ?? 15_000),
      });
      if (!response.ok) {
        return { channel: "discord", status: "failed", idempotencyKey: ctx.idempotencyKey, error: `HTTP ${response.status}`, deliveredAt: new Date().toISOString() };
      }
      const data = await response.json().catch(() => ({})) as { id?: string };
      return { channel: "discord", status: "sent", idempotencyKey: ctx.idempotencyKey, ...(data.id ? { messageId: String(data.id) } : {}), deliveredAt: new Date().toISOString() };
    } catch (error) {
      return { channel: "discord", status: "failed", idempotencyKey: ctx.idempotencyKey, error: redact(error instanceof Error ? error.message : String(error)), deliveredAt: new Date().toISOString() };
    }
  },
};
