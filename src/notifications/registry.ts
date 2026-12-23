import { createHash } from "node:crypto";
import type { DeliveryReceiptSummary, GeneratedDawnBrief } from "../report/dawn-brief.js";
import type { NotificationAdapter } from "./types.js";
import { discordAdapter } from "./adapters/discord.js";
import { telegramAdapter } from "./adapters/telegram.js";
import { webhookAdapter } from "./adapters/webhook.js";

const BUILTIN_ADAPTERS: readonly NotificationAdapter[] = [
  discordAdapter,
  telegramAdapter,
  webhookAdapter,
];

export function listAdapters(): readonly NotificationAdapter[] {
  return BUILTIN_ADAPTERS;
}

export function getAdapter(id: string): NotificationAdapter | undefined {
  return BUILTIN_ADAPTERS.find((adapter) => adapter.id === id.toLowerCase());
}

export async function deliverDawnBrief(
  brief: GeneratedDawnBrief,
  channels: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<readonly DeliveryReceiptSummary[]> {
  const receipts: DeliveryReceiptSummary[] = [];
  const unique = [...new Set(channels.map((c) => c.trim().toLowerCase()).filter(Boolean))];
  for (const channel of unique) {
    const idempotencyKey = createHash("sha256").update(`deliver:${brief.facts.runId}:${channel}`).digest("hex").slice(0, 24);
    if (channel === "console") {
      console.log("\n" + brief.markdown);
      receipts.push({ channel: "console", status: "sent", idempotencyKey, deliveredAt: new Date().toISOString() });
      continue;
    }
    if (channel === "file") {
      receipts.push({ channel: "file", status: "sent", idempotencyKey, messageId: brief.htmlPath, deliveredAt: new Date().toISOString() });
      continue;
    }
    const adapter = getAdapter(channel);
    if (!adapter) {
      receipts.push({
        channel,
        status: "skipped",
        idempotencyKey,
        error: `unknown notification channel "${channel}" (supported: console, file, discord, telegram, webhook)`,
        deliveredAt: new Date().toISOString(),
      });
      continue;
    }
    const receipt = await adapter.send(brief, env, { idempotencyKey });
    receipts.push(receipt);
  }
  return receipts;
}
