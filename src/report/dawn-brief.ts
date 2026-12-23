import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { InvestigatorVerdict } from "../agents/investigator.js";
import type { KeshavaOutcome } from "../integrations/keshava.js";
import type { ObservationRecord, StoredFinding } from "../storage/observer-store.js";
import { createRedactor } from "../security.js";
import type { AgentProfiles } from "../profiles.js";
import { writeVoiceNotes, type VoiceNote } from "./voice.js";

export interface EvidenceVerificationSummary {
  readonly stream: string;
  readonly valid: boolean;
  readonly count: number;
  readonly error?: string;
}

export interface DeliveryReceiptSummary {
  readonly channel: string;
  readonly status: "sent" | "failed" | "skipped";
  readonly idempotencyKey: string;
  readonly messageId?: string;
  readonly error?: string;
  readonly deliveredAt: string;
}

export interface DawnBriefInput {
  readonly runId: string;
  readonly mode: "finite" | "continuous" | "once";
  readonly requestedDuration?: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly elapsedMs: number;
  readonly stoppedReason: "completed" | "signal" | "once" | "error";
  readonly repository: string;
  readonly branch: string;
  readonly commitSha?: string;
  readonly clusterContext: string;
  readonly clusterId?: string;
  readonly namespaces: readonly string[];
  readonly agentNames: Readonly<{ observer: string; investigator: string; steward: string }>;
  readonly observations: readonly ObservationRecord[];
  readonly findings: readonly StoredFinding[];
  readonly verdicts: readonly InvestigatorVerdict[];
  readonly stewardOutcomes: readonly KeshavaOutcome[];
  readonly gaps: readonly string[];
  readonly evidenceVerification: readonly EvidenceVerificationSummary[];
  readonly deliveries?: readonly DeliveryReceiptSummary[];
  readonly warnings?: readonly string[];
  readonly profiles?: AgentProfiles;
}

export interface DawnBriefFacts {
  readonly protocol: "driftcourt/dawn-brief/v1";
  readonly runId: string;
  readonly overall: "HEALTHY" | "ATTENTION NEEDED" | "PARTIAL";
  readonly mode: DawnBriefInput["mode"];
  readonly requestedDuration?: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly elapsedMs: number;
  readonly elapsedHuman: string;
  readonly stoppedReason: DawnBriefInput["stoppedReason"];
  readonly repository: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly clusterContext: string;
  readonly clusterId: string;
  readonly namespaces: readonly string[];
  readonly agentNames: DawnBriefInput["agentNames"];
  readonly counts: {
    readonly scans: number;
    readonly cleanScans: number;
    readonly driftScans: number;
    readonly partialScans: number;
    readonly unavailableScans: number;
    readonly findings: number;
    readonly verdicts: number;
    readonly adoptCandidates: number;
    readonly unsafeVerdicts: number;
    readonly controllerManagedVerdicts: number;
    readonly needsHumanVerdicts: number;
    readonly driftReviewVerdicts: number;
    readonly stewardTasks: number;
    readonly readyForReviewPrs: number;
  };
  readonly latestHealth: { readonly status: string; readonly latencyMs?: number };
  readonly latestWorkload?: ObservationRecord["workloadMetrics"];
  readonly findings: readonly {
    readonly findingId: string;
    readonly version: number;
    readonly resource: string;
    readonly fieldPath: string;
    readonly changeClass: string;
    readonly occurrences: number;
    readonly manifestFile?: string;
    readonly verdict: string;
    readonly explanation: string;
    readonly recommendedNextStep: string;
    readonly requiresHumanApproval: boolean;
  }[];
  readonly gitWork: readonly {
    readonly taskId: string;
    readonly status: string;
    readonly branch: string;
    readonly prUrl?: string;
    readonly files: readonly string[];
    readonly sonarStatus: string;
    readonly sonarLink?: string;
    readonly reason?: string;
  }[];
  readonly needsAttention: readonly string[];
  readonly nextMove: string;
  readonly gaps: readonly string[];
  readonly evidenceVerification: readonly EvidenceVerificationSummary[];
  readonly evidenceValid: boolean;
  readonly deliveries: readonly DeliveryReceiptSummary[];
  readonly warnings: readonly string[];
  readonly agentNotes: Readonly<{ observer: string; investigator: string; steward: string }>;
}

export interface GeneratedDawnBrief {
  readonly facts: DawnBriefFacts;
  readonly markdown: string;
  readonly html: string;
  readonly outputDir: string;
  readonly factsPath: string;
  readonly markdownPath: string;
  readonly htmlPath: string;
  readonly voiceNotes?: readonly VoiceNote[];
}

export function buildDawnBrief(input: DawnBriefInput): { facts: DawnBriefFacts; markdown: string; html: string } {
  const redact = createRedactor();
  const cleanScans = input.observations.filter((o) => o.status === "CLEAN").length;
  const driftScans = input.observations.filter((o) => o.status === "DRIFT").length;
  const partialScans = input.observations.filter((o) => o.status === "PARTIAL").length;
  const unavailableScans = input.observations.filter((o) => o.status === "UNAVAILABLE").length;
  const lastObs = input.observations.at(-1);
  const verdictByFinding = new Map<string, InvestigatorVerdict>();
  for (const v of input.verdicts) verdictByFinding.set(`${v.findingId}:${v.version}`, v);

  const findingSummaries = input.findings.map((f) => {
    const v = verdictByFinding.get(`${f.findingId}:${f.version}`);
    return {
      findingId: f.findingId,
      version: f.version,
      resource: `${f.kind}/${f.namespace}/${f.name}`,
      fieldPath: f.fieldPath,
      changeClass: f.changeClass,
      occurrences: f.occurrences,
      ...(f.manifestFile ? { manifestFile: f.manifestFile } : {}),
      verdict: v?.verdict ?? "UNINVESTIGATED",
      explanation: redact(v?.explanation ?? "No verdict recorded for this finding."),
      recommendedNextStep: redact(v?.recommendedNextStep ?? "Review finding evidence manually."),
      requiresHumanApproval: v?.requiresHumanApproval ?? true,
    };
  });

  const adoptCandidates = input.verdicts.filter((v) => v.verdict === "ADOPT_CANDIDATE").length;
  const unsafeVerdicts = input.verdicts.filter((v) => v.verdict === "UNSAFE").length;
  const controllerManagedVerdicts = input.verdicts.filter((v) => v.verdict === "CONTROLLER_MANAGED").length;
  const needsHumanVerdicts = input.verdicts.filter((v) => v.verdict === "NEEDS_HUMAN").length;
  const driftReviewVerdicts = input.verdicts.filter((v) => v.verdict === "DRIFT_REVIEW").length;
  const readyForReviewPrs = input.stewardOutcomes.filter((s) => s.status === "READY_FOR_REVIEW").length;

  const gitWork = input.stewardOutcomes.map((o) => ({
    taskId: o.taskId,
    status: o.status,
    branch: o.branch,
    ...(o.prUrl ? { prUrl: o.prUrl } : {}),
    files: o.files,
    sonarStatus: o.sonar.status,
    ...(o.sonar.link ? { sonarLink: o.sonar.link } : {}),
    ...(o.reason ? { reason: redact(o.reason) } : {}),
  }));

  const evidenceValid = input.evidenceVerification.every((e) => e.valid);
  const needsAttention: string[] = [];
  if (unsafeVerdicts > 0) needsAttention.push(`${unsafeVerdicts} finding(s) blocked as UNSAFE by policy.`);
  if (needsHumanVerdicts > 0) needsAttention.push(`${needsHumanVerdicts} finding(s) require human review (NEEDS_HUMAN).`);
  if (driftReviewVerdicts > 0) needsAttention.push(`${driftReviewVerdicts} finding(s) flagged DRIFT_REVIEW.`);
  if (unavailableScans > 0) needsAttention.push(`${unavailableScans} scan(s) were UNAVAILABLE (cluster or Git unreachable).`);
  if (partialScans > 0) needsAttention.push(`${partialScans} scan(s) were PARTIAL.`);
  if (!evidenceValid) needsAttention.push("One or more evidence hash chains failed verification.");
  if (input.gaps.length > 0) needsAttention.push(`${input.gaps.length} monitoring gap(s) recorded.`);
  for (const s of input.stewardOutcomes) {
    if (s.status === "NEEDS_HUMAN" || s.status === "BLOCKED" || s.status === "FAILED") {
      needsAttention.push(`Steward task ${s.taskId.slice(0, 12)} finished as ${s.status}${s.reason ? `: ${redact(s.reason)}` : ""}.`);
    }
  }

  let overall: DawnBriefFacts["overall"] = "HEALTHY";
  if (unsafeVerdicts > 0 || needsHumanVerdicts > 0 || driftReviewVerdicts > 0 || !evidenceValid) overall = "ATTENTION NEEDED";
  else if (unavailableScans > 0 || partialScans > 0 || input.gaps.length > 0 || input.observations.length === 0) overall = "PARTIAL";

  const elapsedHuman = formatElapsed(input.elapsedMs);
  const latestHealth = lastObs?.health ? { status: lastObs.health.status, ...(lastObs.health.latencyMs !== undefined ? { latencyMs: lastObs.health.latencyMs } : {}) } : { status: "UNKNOWN" };
  const commitSha = input.commitSha ?? lastObs?.commitSha ?? "UNKNOWN";
  const clusterId = input.clusterId ?? lastObs?.clusterId ?? "UNKNOWN";

  const nextMove = unsafeVerdicts > 0
    ? "Check the UNSAFE violation(s) first, before you change anything in Git or the cluster."
    : needsHumanVerdicts > 0 || driftReviewVerdicts > 0
      ? "Peep the findings in the Decisions section and pick: adopt it or revert it in Git."
      : unavailableScans > 0
        ? "Check your read-only kubeconfig and Git checkout access, then run DriftCourt again."
        : readyForReviewPrs > 0
          ? "Go review the draft PR(s) in Git work. Nothing got auto-merged."
          : overall === "PARTIAL"
            ? "No drift flagged, but the check was incomplete. Look at the gaps and run it again."
            : "Nothing to do, cluster matched Git the whole shift. We love to see it.";

  const observerNote = `👀 ${input.agentNames.observer}: watched ${input.namespaces.join(", ")} on ${input.clusterContext} for ${elapsedHuman}. ${input.observations.length} scan(s): ${cleanScans} clean, ${driftScans} drift, ${partialScans} partial, ${unavailableScans} unavailable. App health is giving ${latestHealth.status}.`;
  const investigatorNote = `🕵️ ${input.agentNames.investigator}: judged ${input.verdicts.length} finding(s), no cap. ${controllerManagedVerdicts} controller-managed, ${adoptCandidates} adopt candidate(s), ${driftReviewVerdicts} drift review, ${unsafeVerdicts} unsafe, ${needsHumanVerdicts} need a human.`;
  const stewardNote = `🧹 ${input.agentNames.steward}: ${input.stewardOutcomes.length === 0 ? "no approved Git tasks ran." : `ran ${input.stewardOutcomes.length} task(s), ${readyForReviewPrs} ready for review.`} Nothing merged, cluster untouched.`;

  const warnings = [
    ...(input.warnings ?? []).map((w) => redact(w)),
    ...input.observations.flatMap((o) => o.warnings.map((w) => redact(w))),
  ];

  const facts: DawnBriefFacts = {
    protocol: "driftcourt/dawn-brief/v1",
    runId: input.runId,
    overall,
    mode: input.mode,
    ...(input.requestedDuration ? { requestedDuration: input.requestedDuration } : {}),
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    elapsedMs: input.elapsedMs,
    elapsedHuman,
    stoppedReason: input.stoppedReason,
    repository: input.repository,
    branch: input.branch,
    commitSha,
    clusterContext: input.clusterContext,
    clusterId,
    namespaces: [...input.namespaces],
    agentNames: input.agentNames,
    counts: {
      scans: input.observations.length,
      cleanScans,
      driftScans,
      partialScans,
      unavailableScans,
      findings: input.findings.length,
      verdicts: input.verdicts.length,
      adoptCandidates,
      unsafeVerdicts,
      controllerManagedVerdicts,
      needsHumanVerdicts,
      driftReviewVerdicts,
      stewardTasks: input.stewardOutcomes.length,
      readyForReviewPrs,
    },
    latestHealth,
    ...(lastObs?.workloadMetrics ? { latestWorkload: lastObs.workloadMetrics } : {}),
    findings: findingSummaries,
    gitWork,
    needsAttention,
    nextMove,
    gaps: [...input.gaps],
    evidenceVerification: [...input.evidenceVerification],
    evidenceValid,
    deliveries: [...(input.deliveries ?? [])],
    warnings: [...new Set(warnings)].slice(0, 50),
    agentNotes: {
      observer: observerNote,
      investigator: investigatorNote,
      steward: stewardNote,
    },
  };

  return { facts, markdown: renderMarkdown(facts), html: renderHtml(facts) };
}

export async function writeDawnBrief(outputDir: string, input: DawnBriefInput): Promise<GeneratedDawnBrief> {
  await mkdir(outputDir, { recursive: true });
  const { facts, markdown, html } = buildDawnBrief(input);
  const factsPath = join(outputDir, "facts.json");
  const markdownPath = join(outputDir, "dawn-brief.md");
  const htmlPath = join(outputDir, "dawn-brief.html");
  await writeFile(factsPath, JSON.stringify(facts, null, 2), "utf8");
  await writeFile(markdownPath, markdown, "utf8");
  const voiceNotes = await writeVoiceNotes(outputDir, facts, input.profiles);
  const players = voiceNotes.map((note) => `<p><strong>${escapeVoice(note.name)}</strong><br>${note.audioPath ? `<audio controls src="voice-${note.id}.ogg"></audio><br>` : "(audio unavailable)<br>"}${escapeVoice(note.script)}</p>`).join("");
  await writeFile(htmlPath, html.replace("</body>", () => `<section><h2>Voice notes</h2>${players}</section></body>`), "utf8");
  return { voiceNotes,  facts, markdown, html, outputDir, factsPath, markdownPath, htmlPath };
}

function renderMarkdown(f: DawnBriefFacts): string {
  const lines: string[] = [
    "# DriftCourt — The Dawn Brief ☀️",
    "",
    `Repo: \`${f.repository}\` · branch \`${f.branch}\` · commit \`${f.commitSha.slice(0, 12)}\` | Shift: ${f.startedAt} → ${f.endedAt} (${f.elapsedHuman}) | Cluster: \`${f.clusterContext}\` · namespaces: ${f.namespaces.join(", ")} | Run ID: \`${f.runId}\``,
    "",
    `**Overall: ${f.overall}**`,
    "",
    "## TL;DR bestie ⚡",
    `- ${f.agentNotes.observer}`,
    `- ${f.agentNotes.investigator}`,
    `- ${f.agentNotes.steward}`,
    "",
    "## What the squad saw 👀",
    `- Scans: ${f.counts.scans} total (${f.counts.cleanScans} clean, ${f.counts.driftScans} drift, ${f.counts.partialScans} partial, ${f.counts.unavailableScans} unavailable)`,
    `- Latest app health: ${f.latestHealth.status}${f.latestHealth.latencyMs !== undefined ? ` (${f.latestHealth.latencyMs}ms)` : ""}`,
    ...(f.latestWorkload ? [`- Workloads: ${f.latestWorkload.podCount} pod(s), ${f.latestWorkload.restartCount} restart(s)`] : []),
    `- Gaps: ${f.gaps.length === 0 ? "None" : f.gaps.join("; ")}`,
    "",
    "## Decisions (the verdict tea ☕)",
  ];

  if (f.findings.length === 0) {
    lines.push("No drift findings recorded during this shift.");
  } else {
    for (const item of f.findings) {
      lines.push(`- **${item.resource}** \`${item.fieldPath}\` (${item.changeClass}, seen ${item.occurrences}×) → **${item.verdict}** — ${item.explanation}`);
    }
  }

  lines.push("", "## Git work 🛠️");
  if (f.gitWork.length === 0) {
    lines.push("No Git-only PR tasks were executed. Nothing merged, cluster untouched.");
  } else {
    for (const task of f.gitWork) {
      lines.push(`- Task \`${task.taskId.slice(0, 12)}\` (\`${task.branch}\`) → **${task.status}** | Sonar: ${task.sonarStatus}${task.prUrl ? ` | PR: ${task.prUrl}` : ""}${task.reason ? ` — ${task.reason}` : ""}`);
    }
  }

  lines.push("", "## Red flags 🚩");
  if (f.needsAttention.length === 0) lines.push("None, we're chillin.");
  else for (const item of f.needsAttention) lines.push(`- ${item}`);

  lines.push("", "## Your move 👉", f.nextMove, "", "## Fine print");
  lines.push(`- Mode: ${f.mode}${f.requestedDuration ? ` (${f.requestedDuration})` : ""}, stopped reason: ${f.stoppedReason}`);
  lines.push(`- Agents: observer=${f.agentNames.observer}, investigator=${f.agentNames.investigator}, steward=${f.agentNames.steward}`);
  lines.push(`- Cluster ID: \`${f.clusterId}\``);
  if (f.warnings.length > 0) {
    lines.push("- Warnings:");
    for (const w of f.warnings.slice(0, 10)) lines.push(`  - ${w}`);
  }

  lines.push("", "## Receipts 🧾");
  lines.push(`- Hash-chain integrity: **${f.evidenceValid ? "VALID" : "INVALID"}** (${f.evidenceVerification.map((e) => `${e.stream}:${e.valid ? "ok" : "fail"}(${e.count})`).join(", ")})`);
  if (f.deliveries.length === 0) {
    lines.push("- Deliveries: local files only (no external channel receipts recorded yet).");
  } else {
    for (const d of f.deliveries) {
      lines.push(`- ${d.channel}: **${d.status}**${d.messageId ? ` (id: ${d.messageId})` : ""}${d.error ? ` — ${d.error}` : ""}`);
    }
  }
  lines.push(`- Re-render: \`driftcourt report ${f.runId}\``, "");
  return lines.join("\n");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderHtml(f: DawnBriefFacts): string {
  const badgeColor = f.overall === "HEALTHY" ? "#16a34a" : f.overall === "PARTIAL" ? "#d97706" : "#dc2626";
  const findingsRows = f.findings.length === 0
    ? "<p>No drift findings recorded during this shift.</p>"
    : `<table><thead><tr><th>Resource</th><th>Field</th><th>Seen</th><th>Verdict</th><th>Reason</th></tr></thead><tbody>${f.findings.map((item) => `<tr><td><code>${escapeHtml(item.resource)}</code></td><td><code>${escapeHtml(item.fieldPath)}</code></td><td>${item.occurrences}</td><td><strong>${escapeHtml(item.verdict)}</strong></td><td>${escapeHtml(item.explanation)}</td></tr>`).join("")}</tbody></table>`;

  const gitRows = f.gitWork.length === 0
    ? "<p>No Git-only PR tasks were executed. Nothing merged, cluster untouched.</p>"
    : `<ul>${f.gitWork.map((t) => `<li><code>${escapeHtml(t.taskId.slice(0, 12))}</code> (<code>${escapeHtml(t.branch)}</code>) → <strong>${escapeHtml(t.status)}</strong> · Sonar: ${escapeHtml(t.sonarStatus)}${t.prUrl ? ` · <a href="${escapeHtml(t.prUrl)}">Draft PR</a>` : ""}</li>`).join("")}</ul>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>DriftCourt Dawn Brief — ${escapeHtml(f.runId)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 2rem; background: #0f172a; color: #e2e8f0; line-height: 1.5; }
  .wrap { max-width: 960px; margin: 0 auto; }
  h1 { margin: 0 0 .25rem; font-size: 1.8rem; }
  .meta { color: #94a3b8; font-size: .9rem; margin-bottom: 1rem; }
  .badge { display: inline-block; padding: .25rem .75rem; border-radius: 999px; font-weight: 700; font-size: .85rem; background: ${badgeColor}; color: #fff; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 1.1rem 1.25rem; margin-top: 1rem; }
  h2 { margin: 0 0 .6rem; font-size: 1.15rem; color: #f8fafc; }
  table { width: 100%; border-collapse: collapse; font-size: .9rem; }
  th, td { text-align: left; padding: .5rem; border-bottom: 1px solid #334155; vertical-align: top; }
  code { background: #0f172a; padding: .1rem .35rem; border-radius: 4px; font-size: .85em; }
  a { color: #38bdf8; }
</style>
</head>
<body>
<div class="wrap">
  <h1>DriftCourt — The Dawn Brief</h1>
  <div class="meta">Repo: <code>${escapeHtml(f.repository)}</code> (${escapeHtml(f.branch)} @ <code>${escapeHtml(f.commitSha.slice(0, 12))}</code>) · Cluster: <code>${escapeHtml(f.clusterContext)}</code> · Namespaces: ${escapeHtml(f.namespaces.join(", "))} · Shift: ${escapeHtml(f.elapsedHuman)} · Run: <code>${escapeHtml(f.runId)}</code></div>
  <span class="badge">${escapeHtml(f.overall)}</span>
  <div class="card"><h2>TL;DR bestie ⚡</h2><ul><li>${escapeHtml(f.agentNotes.observer)}</li><li>${escapeHtml(f.agentNotes.investigator)}</li><li>${escapeHtml(f.agentNotes.steward)}</li></ul></div>
  <div class="card"><h2>What the squad saw 👀</h2><p>Scans: <strong>${f.counts.scans}</strong> (${f.counts.cleanScans} clean, ${f.counts.driftScans} drift, ${f.counts.partialScans} partial, ${f.counts.unavailableScans} unavailable) · App health: <strong>${escapeHtml(f.latestHealth.status)}</strong> · Gaps: ${f.gaps.length === 0 ? "None" : escapeHtml(f.gaps.join("; "))}</p></div>
  <div class="card"><h2>Decisions</h2>${findingsRows}</div>
  <div class="card"><h2>Git work</h2>${gitRows}</div>
  <div class="card"><h2>Red flags 🚩</h2>${f.needsAttention.length === 0 ? "<p>None.</p>" : `<ul>${f.needsAttention.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`}</div>
  <div class="card"><h2>Your move 👉</h2><p>${escapeHtml(f.nextMove)}</p></div>
  <div class="card"><h2>Evidence &amp; delivery</h2><p>Hash-chain integrity: <strong>${f.evidenceValid ? "VALID" : "INVALID"}</strong></p><p>${f.deliveries.length === 0 ? "Local files saved." : f.deliveries.map((d) => `${escapeHtml(d.channel)}: ${escapeHtml(d.status)}`).join(" · ")}</p></div>
</div>
</body>
</html>`;
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function escapeVoice(text: string): string { return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }

/** Short Gen Z chat message used by Telegram and Discord. */
export function chatReport(f: DawnBriefFacts, limit: number): string {
  const vibe = { HEALTHY: "✅ we're so back", PARTIAL: "🟡 kinda mid, check incomplete", "ATTENTION NEEDED": "🚨 not the vibe" }[f.overall];
  const head = [greeting(new Date().getHours()), `☀️ DriftCourt Dawn Brief: ${f.overall} ${vibe}`, `👉 Your move: ${f.nextMove}`];
  const flags = f.needsAttention.length ? ["🚩 Red flags", ...f.needsAttention.map((item) => `• ${item}`)] : ["🚩 Red flags: none"];
  return [...head, "", f.agentNotes.observer, "", f.agentNotes.investigator, "", f.agentNotes.steward, "", ...flags, "", `Run ${f.runId} · ${f.elapsedHuman}`].join("\n").slice(0, limit);
}

function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning bestie 🌅";
  if (hour >= 12 && hour < 17) return "Good afternoon fam 😎";
  if (hour >= 17 && hour < 21) return "Good evening legends 🌆";
  return "Up late? Good night shift, fam 🌙";
}
