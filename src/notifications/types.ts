import type { DeliveryReceiptSummary, GeneratedDawnBrief } from "../report/dawn-brief.js";

export interface NotificationValidationResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface NotificationAdapter {
  readonly id: string;
  readonly status: "live-tested" | "mock-tested" | "untested";
  readonly capabilities: Readonly<{
    text: boolean;
    fileUpload: boolean;
    richFormatting: boolean;
  }>;
  validate(env: NodeJS.ProcessEnv): NotificationValidationResult;
  send(brief: GeneratedDawnBrief, env: NodeJS.ProcessEnv, ctx: { readonly idempotencyKey: string; readonly timeoutMs?: number }): Promise<DeliveryReceiptSummary>;
}
