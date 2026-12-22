import type { ZodType } from "zod";
import type { DriftCourtConfig } from "../config.js";

export type ProviderErrorKind = "unavailable" | "auth" | "rate_limit" | "timeout" | "invalid_output" | "unsupported";
export interface ProviderCapabilities {
  readonly structuredOutput: "native" | "json-mode" | "text-only";
  readonly toolCalling: boolean;
  readonly streaming: boolean;
  readonly local: boolean;
  readonly maxContext?: number;
}
export type ProviderStatus =
  | Readonly<{ ok: true; provider: string; model: string }>
  | Readonly<{ ok: false; error: Readonly<{ kind: ProviderErrorKind; message: string }>; provider: string; model?: string }>;
export interface ReasoningRequest<T> {
  readonly agentId: "investigator";
  readonly purpose: string;
  readonly system: string;
  readonly input: unknown;
  readonly schema: ZodType<T>;
  readonly schemaName: string;
  readonly timeoutMs: number;
  readonly maxOutputTokens?: number;
}
export type ReasoningResult<T> =
  | Readonly<{ ok: true; value: T; provider: string; model: string; latencyMs: number }>
  | Readonly<{ ok: false; error: Readonly<{ kind: ProviderErrorKind; message: string }>; provider: string; model?: string; latencyMs: number }>;
export interface ReasoningPort {
  readonly id: string;
  capabilities(): Promise<ProviderCapabilities>;
  check(options?: { readonly live?: boolean }): Promise<ProviderStatus>;
  generateStructured<T>(request: ReasoningRequest<T>): Promise<ReasoningResult<T>>;
}
export type ReasoningProfile = DriftCourtConfig["providers"]["profiles"][string];
export type ReasoningProviderConfig = DriftCourtConfig["providers"];
export type ProviderFactory = (profileId: string, profile: ReasoningProfile) => ReasoningPort;

export type ProviderResolution =
  | Readonly<{ status: "ready"; profileId: string; profile: ReasoningProfile; port: ReasoningPort }>
  | Readonly<{ status: "unconfigured"; profileId: string }>
  | Readonly<{ status: "unsupported"; profileId: string; adapter: string }>
  | Readonly<{ status: "factory-error"; profileId: string }>;

export class ReasoningProviderRegistry {
  readonly #factories = new Map<string, ProviderFactory>();
  register(adapter: string, factory: ProviderFactory): void {
    if (!adapter.trim()) throw new TypeError("provider adapter name must not be empty");
    if (this.#factories.has(adapter)) throw new Error(`provider adapter already registered: ${adapter}`);
    this.#factories.set(adapter, factory);
  }
  resolve(profileId: string, providers: ReasoningProviderConfig): ProviderResolution {
    const profile = providers.profiles[profileId];
    if (!profile) return { status: "unconfigured", profileId };
    const factory = this.#factories.get(profile.adapter);
    if (!factory) return { status: "unsupported", profileId, adapter: profile.adapter };
    try { return { status: "ready", profileId, profile, port: factory(profileId, profile) }; }
    catch { return { status: "factory-error", profileId }; }
  }
}
