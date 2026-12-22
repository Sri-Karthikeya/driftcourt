import { z } from "zod";

export type SonarGateStatus = "PASSED" | "FAILED" | "NOT_COMPUTED";
export interface SonarGateResult {
  readonly status: SonarGateStatus;
  readonly projectKey: string;
  readonly pullRequest: string;
  readonly checkedAt: string;
  readonly reason?: string;
  readonly link?: string;
}

const responseSchema = z.object({
  projectStatus: z.object({ status: z.string() }).passthrough(),
}).passthrough();

export interface SonarQubeClientOptions {
  readonly baseUrl?: string;
  readonly token?: string;
  readonly timeoutMs?: number;
  readonly fetcher?: typeof fetch;
  readonly now?: () => Date;
}

/** Reads a real PR quality gate. Unknown, pending, inaccessible, or malformed results never pass. */
export class SonarQubeClient {
  readonly #baseUrl: URL;
  readonly #token: string | undefined;
  readonly #timeoutMs: number;
  readonly #fetcher: typeof fetch;
  readonly #now: () => Date;

  constructor(options: SonarQubeClientOptions = {}) {
    this.#baseUrl = new URL(options.baseUrl ?? "https://sonarcloud.io");
    if (this.#baseUrl.protocol !== "https:" && this.#baseUrl.hostname !== "localhost") {
      throw new Error("SonarQube URL must use HTTPS");
    }
    this.#token = options.token;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1) throw new Error("timeoutMs must be a positive safe integer");
    this.#fetcher = options.fetcher ?? fetch;
    this.#now = options.now ?? (() => new Date());
  }

  async readPullRequestGate(projectKey: string, pullRequest: string): Promise<SonarGateResult> {
    const base = { projectKey, pullRequest, checkedAt: this.#now().toISOString() };
    if (!projectKey.trim() || !pullRequest.trim()) return { ...base, status: "NOT_COMPUTED", reason: "project key and pull request are required" };
    if (!this.#token) return { ...base, status: "NOT_COMPUTED", reason: "runtime SonarQube token is not configured" };

    const endpoint = new URL("/api/qualitygates/project_status", this.#baseUrl);
    endpoint.searchParams.set("pullRequest", pullRequest);
    endpoint.searchParams.set("projectKey", projectKey);
    const authorization = `Basic ${Buffer.from(`${this.#token}:`, "utf8").toString("base64")}`;
    try {
      const response = await this.#fetcher(endpoint, {
        method: "GET",
        headers: { authorization, accept: "application/json" },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) return { ...base, status: "NOT_COMPUTED", reason: `SonarQube returned HTTP ${response.status}` };
      const rawResponse: unknown = await response.json();
      const parsed = responseSchema.safeParse(rawResponse);
      if (!parsed.success) return { ...base, status: "NOT_COMPUTED", reason: "SonarQube response did not match the expected quality-gate shape" };
      const status = parsed.data.projectStatus.status;
      if (status === "OK") return { ...base, status: "PASSED" };
      if (status === "ERROR") return { ...base, status: "FAILED", reason: "SonarQube quality gate failed" };
      return { ...base, status: "NOT_COMPUTED", reason: `SonarQube quality gate is ${status || "unknown"}` };
    } catch (error) {
      const reason = error instanceof Error && error.name === "TimeoutError"
        ? "SonarQube request timed out"
        : "SonarQube result could not be read";
      return { ...base, status: "NOT_COMPUTED", reason };
    }
  }
}
