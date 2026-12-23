#!/usr/bin/env node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { applyAgentName, loadConfig, setInvestigatorProfile } from "./config.js";
import { discover, initialize, inspectEnvironment } from "./doctor.js";
import { ensurePrivateDir } from "./security.js";
import { readFileSync, watchFile, writeFileSync } from "node:fs";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { loadProfiles, saveProfiles, type AgentId } from "./profiles.js";
import { addNote, exportEvidence, publicRunDirectory } from "./evidence-tools.js";
import { ReasoningProviderRegistry } from "./providers/reasoning.js";
import { voiceScripts } from "./report/voice.js";
import { isAlive, loadSession } from "./session.js";
import { parseDuration } from "./duration.js";
import { TirionAdapter } from "./integrations/tirion-adapter.js";
import { createTestBriefForChannelTest, generateRunReport, loadDotEnv, runDriftCourt, verifyRunEvidence } from "./runner.js";
import { deliverDawnBrief, listAdapters } from "./notifications/registry.js";

function parseFlags(args: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg?.startsWith("--") && next && !next.startsWith("--")) {
      out[arg.slice(2)] = next;
      i += 1;
    }
  }
  return out;
}

const [command = "--help", ...args] = process.argv.slice(2);
try {
  if (command === "--help" || command === "-h" || command === "help") printHelp();
  else if (command === "init") {
    const flags = parseFlags(args);
    const config = await loadConfig({ overrides: {
      ...(flags["data-dir"] ? { dataDir: flags["data-dir"] } : {}),
      agents: {
        ...(flags["observer-name"] ? { observer: flags["observer-name"] } : {}),
        ...(flags["investigator-name"] ? { investigator: flags["investigator-name"] } : {}),
        ...(flags["steward-name"] ? { steward: flags["steward-name"] } : {}),
      },
    } });
    const result = await initialize(config.dataDir, process.cwd(), config.agents);
    console.log(`Private config: ${result.configPath}\nPrivate env file: ${result.envPath}\nProject .gitignore protects local state: ${result.gitignoreSafe ? "yes" : "no (add .driftcourt/ and .env)"}`);
  } else if (command === "doctor") {
    const checks = await inspectEnvironment();
    for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}${check.fix ? `\n  Fix: ${check.fix}` : ""}`);
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } else if (command === "preflight") {
    const config = await loadConfig();
    const checks = await inspectEnvironment();
    const privateDir = await ensurePrivateDir(config.dataDir);
    checks.push({ name: "Private state", ok: true, detail: privateDir });
    for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}${check.fix ? `\n  Fix: ${check.fix}` : ""}`);
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } else if (command === "logs" || command === "note" || command === "export-evidence") {
    const runId = args[0];
    if (!runId || runId.startsWith("--")) throw new Error(`usage: driftcourt ${command} <run-id>`);
    const config = await loadConfig();
    if (command === "note") {
      const text = args.slice(1).join(" ").trim();
      if (!text) throw new Error('usage: driftcourt note <run-id> "text"');
      await addNote(config.dataDir, runId, text);
      console.log("note saved; run `driftcourt report` to include it");
    } else if (command === "export-evidence") {
      const files = await exportEvidence(config.dataDir, runId, parseFlags(args.slice(1)).out ?? "evidence", await verifyRunEvidence(config.dataDir, runId));
      console.log(`exported: ${files.join(", ")}. Read them before you commit.`);
    } else {
      const path = join(await publicRunDirectory(config.dataDir, runId), "events.log");
      let printed = 0;
      const print = () => {
        const text = readFileSync(path, "utf8");
        process.stdout.write(text.slice(printed));
        printed = text.length;
      };
      print();
      if (args.includes("-f") || args.includes("--follow")) watchFile(path, { interval: 1_000 }, print);
    }
  } else if (command === "providers" && (args[0] === "list" || args[0] === "check")) {
    const { providers } = await loadConfig();
    const registry = new ReasoningProviderRegistry();
    console.log(`investigator uses: ${providers.investigatorProfile}`);
    const ids = Object.keys(providers.profiles);
    if (!ids.length) console.log("no model profiles configured; deterministic mode");
    for (const id of ids) console.log(args[0] === "list" ? `${id}: ${providers.profiles[id]?.adapter}` : `${id}: ${registry.resolve(id, providers).status}`);
  } else if (command === "agents" && (args[0] === "set" || args[0] === "reset" || args[0] === "preview")) {
    const config = await loadConfig();
    const ids: readonly AgentId[] = ["observer", "investigator", "steward"];
    const wanted = args[1]?.toLowerCase();
    const id = ids.find((entry) => entry === wanted || config.agents[entry].toLowerCase() === wanted);
    const all = args[0] === "reset" && args[1] === "--all";
    if (!id && !all) throw new Error(`usage: driftcourt agents ${args[0]} <id or name>`);
    const profiles = await loadProfiles(config.dataDir);
    const flags = parseFlags(args.slice(2));
    if (args[0] === "set" && id) {
      const update = Object.fromEntries(["voice", "persona", "color"].flatMap((key) => (flags[key] ? [[key, flags[key]]] : [])));
      if (!Object.keys(update).length) throw new Error("set needs --voice, --persona or --color");
      await saveProfiles(config.dataDir, { ...profiles, [id]: { ...profiles[id], ...update } });
      console.log(`${id} updated`);
    } else if (args[0] === "reset") {
      const targets = all ? ids : [id as AgentId];
      for (const target of targets) delete profiles[target];
      await saveProfiles(config.dataDir, profiles);
      const path = join(config.dataDir, "config.yaml");
      let text = "";
      try { text = readFileSync(path, "utf8"); } catch { /* no config file yet */ }
      if (text) {
        const root = (parseYaml(text) ?? {}) as { agents?: Record<string, string> };
        for (const target of targets) delete root.agents?.[target];
        writeFileSync(path, stringifyYaml(root), { mode: 0o600 });
      }
      console.log(`reset: ${targets.join(", ")}`);
    } else if (id) {
      const none = { verdicts: 0, scans: 0, cleanScans: 0, driftScans: 0, partialScans: 0, unavailableScans: 0, adoptCandidates: 0, unsafeVerdicts: 0, controllerManagedVerdicts: 0, driftReviewVerdicts: 0, needsHumanVerdicts: 0, stewardTasks: 0, readyForReviewPrs: 0, findings: 0 };
      const sample = { agentNames: config.agents, counts: none, namespaces: ["sample"], latestHealth: { status: "UNKNOWN" }, overall: "PARTIAL", nextMove: "This is only a preview." } as const;
      console.log(`SAMPLE ONLY: ${voiceScripts(sample as unknown as Parameters<typeof voiceScripts>[0], profiles)[id]}`);
    }
  } else if (command === "agents") {
    const config = await loadConfig();
    const names = { ...config.agents };
    if (args[0] === "list" || !args.length) console.log(Object.entries(names).map(([id, name]) => `${id}: ${name}`).join("\n"));
    else if (args[0] === "rename" && args.length === 3) {
      const id = args[1];
      if (id !== "observer" && id !== "investigator" && id !== "steward") throw new Error("agent id must be observer, investigator or steward");
      const updated = applyAgentName(config, id, args[2] ?? "");
      const path = join(config.dataDir, "config.yaml");
      await ensurePrivateDir(config.dataDir);
      const content = await readFile(path, "utf8").catch(() => "");
      const key = `  ${id}:`;
      const next = content.includes(key) ? content.replace(new RegExp(`^  ${id}:.*$`, "m"), `  ${id}: ${updated.agents[id]}`) : `${content.trimEnd()}\nagents:\n  ${id}: ${updated.agents[id]}\n`;
      await writeFile(path, next, { mode: 0o600 });
      console.log(`${id} renamed to ${updated.agents[id]}`);
    } else throw new Error("usage: driftcourt agents list | rename <id> <display-name>");
  } else if (command === "providers") {
    if (args[0] !== "set" || args[1] !== "investigator" || args.length !== 3) throw new Error("usage: driftcourt providers set investigator <profile-id>");
    const config = await loadConfig();
    const path = await setInvestigatorProfile(args[2] ?? "", config.dataDir);
    console.log(`investigator reasoning profile set to ${args[2]} (${path})`);
  } else if (command === "coding-agent" && args[0] === "check") {
    const config = await loadConfig();
    const result = await discover(config.codingAgent.tirion.bin, ["--version"]);
    console.log(`${result.ok ? "available" : "unavailable"}: ${result.output || "Tirion not found"}`);
    if (result.ok) {
      const adapter = new TirionAdapter({
        binary: config.codingAgent.tirion.bin,
        privateRoot: resolve(config.dataDir),
        accessProfile: config.codingAgent.tirion.accessProfile,
      });
      const check = await adapter.check();
      const help = await discover(config.codingAgent.tirion.bin, ["help", "headless"]);
      const headlessDetected = Boolean(check.capabilities?.prompt) || (help.ok && help.output.includes("--prompt"));
      console.log(`headless prompt support: ${headlessDetected ? "detected" : "not established"}`);
      console.log(`access profile: ${config.codingAgent.tirion.accessProfile}`);
      if (check.capabilities) console.log(`capabilities: ${JSON.stringify(check.capabilities)}`);
      for (const warning of check.warnings) console.log(`warning: ${warning}`);
    } else process.exitCode = 1;
  } else if (command === "channels") {
    const config = await loadConfig();
    await loadDotEnv(join(resolve(config.dataDir), ".env"), process.env);
    if (args[0] === "list" || !args.length) {
      for (const adapter of listAdapters()) {
        const status = adapter.validate(process.env);
        console.log(`${adapter.id} (${adapter.status}): ${status.ok ? "configured" : `not configured — ${status.reason}`}`);
      }
      console.log("console (built-in): always available");
      console.log("file (built-in): always available (saves runs/<runId>/dawn-brief.html and .md)");
    } else if (args[0] === "test") {
      const flags = parseFlags(args.slice(1));
      const notify = (flags.notify ?? "console").split(",").map((c) => c.trim()).filter(Boolean);
      const tmp = await mkdtemp(join(tmpdir(), "driftcourt-channel-test-"));
      try {
        const brief = await createTestBriefForChannelTest(config.agents, tmp);
        const receipts = await deliverDawnBrief(brief, notify, process.env);
        for (const r of receipts) {
          console.log(`${r.channel}: ${r.status}${r.messageId ? ` (id=${r.messageId})` : ""}${r.error ? ` — ${r.error}` : ""}`);
        }
        if (receipts.some((r) => r.status === "failed")) process.exitCode = 1;
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    } else throw new Error("usage: driftcourt channels list | test [--notify discord,telegram,webhook,console]");
  } else if (command === "report") {
    const runId = args[0];
    if (!runId || runId.startsWith("--")) throw new Error("usage: driftcourt report <run-id> [--notify discord,telegram,webhook,console]");
    const flags = parseFlags(args.slice(1));
    const config = await loadConfig();
    const notify = flags.notify ? flags.notify.split(",").map((c) => c.trim()).filter(Boolean) : [];
    const result = await generateRunReport(config.dataDir, runId, notify);
    console.log(`Dawn Brief HTML: ${result.brief.htmlPath}`);
    console.log(`Dawn Brief MD:   ${result.brief.markdownPath}`);
    console.log(`Facts JSON:      ${result.brief.factsPath}`);
    for (const r of result.deliveries) console.log(`Delivery ${r.channel}: ${r.status}${r.error ? ` — ${r.error}` : ""}`);
  } else if (command === "verify-evidence") {
    const runId = args[0];
    if (!runId) throw new Error("usage: driftcourt verify-evidence <run-id>");
    const config = await loadConfig();
    const results = await verifyRunEvidence(config.dataDir, runId);
    for (const r of results) console.log(`${r.valid ? "✓" : "✗"} ${r.stream}: ${r.valid ? "VALID" : "INVALID"} (${r.count} entries)${r.error ? ` — ${r.error}` : ""}`);
    if (results.some((r) => !r.valid)) process.exitCode = 1;
  } else if (command === "resume" || command === "status" || command === "stop") {
    const runId = parseFlags(args)["run-id"] ?? args[0];
    if (!runId || runId.startsWith("--")) throw new Error(`usage: driftcourt ${command} <run-id>`);
    const dataDir = parseFlags(args)["data-dir"];
    const config = await loadConfig({ overrides: dataDir ? { dataDir } : {} });
    const session = await loadSession(config.dataDir, runId);
    const alive = isAlive(session);
    if (command === "status") {
      console.log(`run ${runId}: ${alive ? "running" : session.status === "running" ? "interrupted" : session.status}`);
      console.log(`scans: ${session.scanNumber} | active: ${Math.round(session.activeMs / 1000)}s | last heartbeat: ${session.heartbeatAt}`);
      if (session.options.durationMs) console.log(`remaining: ${Math.round(Math.max(0, session.options.durationMs - session.activeMs) / 1000)}s`);
    } else if (command === "stop") {
      if (!alive) throw new Error(`run ${runId} is not running`);
      process.kill(session.pid, "SIGTERM");
      console.log(`stop signal sent to run ${runId}`);
    } else {
      if (alive) throw new Error(`run ${runId} is still running`);
      if (session.status === "completed" || session.status === "once") throw new Error(`run ${runId} already finished`);
      const result = await runDriftCourt({ ...session.options, resume: session });
      console.log(`\nRun complete: ${result.runId}`);
      console.log(`Dawn Brief HTML: ${result.brief.htmlPath}`);
    }
  } else if (command === "start") {
    const selected = parseFlags(args);
    const config = await loadConfig({ overrides: {
      ...(selected["data-dir"] ? { dataDir: selected["data-dir"] } : {}),
      agents: {
        ...(selected["observer-name"] ? { observer: selected["observer-name"] } : {}),
        ...(selected["investigator-name"] ? { investigator: selected["investigator-name"] } : {}),
        ...(selected["steward-name"] ? { steward: selected["steward-name"] } : {}),
      },
    } });
    const hasOnce = args.includes("--once");
    const hasContinuous = args.includes("--continuous");
    const hasDuration = selected.duration !== undefined;
    const durationModes = Number(hasDuration) + Number(hasContinuous) + Number(hasOnce);
    if (durationModes !== 1) throw new Error("start requires exactly one of --duration <value>, --continuous, or --once");
    let durationMs: number | undefined;
    if (hasDuration) {
      try { durationMs = parseDuration(selected.duration ?? ""); }
      catch { throw new Error("invalid --duration; use a positive value such as 30m or 4h"); }
    }
    const intervalMs = selected.interval ? parseDuration(selected.interval) : 30_000;
    const hasLiveTarget = Boolean(selected.repo || selected["kube-context"] || selected.namespaces);
    if (!hasLiveTarget) {
      console.log(`Validated start overrides: ${JSON.stringify({ agents: config.agents, duration: selected.duration ?? (hasOnce ? "once" : "continuous") })}`);
      console.log("Pass --repo <path> --kube-context <ctx> --namespaces <ns1,ns2> to start live cluster monitoring.");
    } else {
      if (!selected.repo) throw new Error("live start requires --repo <path-to-git-repo>");
      if (!selected["kube-context"]) throw new Error("live start requires --kube-context <context-name>");
      if (!selected.namespaces) throw new Error("live start requires --namespaces <ns1,ns2>");
      const namespaces = selected.namespaces.split(",").map((n) => n.trim()).filter(Boolean);
      const notifyChannels = selected.notify ? selected.notify.split(",").map((c) => c.trim()).filter(Boolean) : ["file"];
      const mode = hasOnce ? "once" : hasContinuous ? "continuous" : "finite";
      const result = await runDriftCourt({
        config,
        ...(selected["run-id"] ? { runId: selected["run-id"] } : {}),
        mode,
        ...(durationMs !== undefined ? { durationMs, requestedDuration: selected.duration } : {}),
        intervalMs,
        repository: selected.repo,
        branch: selected.branch ?? "main",
        manifestPath: selected["manifest-path"] ?? "k8s",
        kubeContext: selected["kube-context"],
        ...(selected.kubeconfig ? { kubeconfigPath: selected.kubeconfig } : {}),
        namespaces,
        allowRemoteCluster: args.includes("--allow-remote-cluster"),
        acknowledgeProduction: args.includes("--i-know-this-is-production"),
        includePodMetrics: args.includes("--include-pod-metrics"),
        watch: args.includes("--watch"),
        ...parseHealth(selected.health, namespaces),
        ...(selected.policy ? { policyPath: selected.policy } : {}),
        ...(selected.ownership ? { ownershipPath: selected.ownership } : {}),
        outputDir: selected["output-dir"] ?? resolve(process.cwd(), "runs"),
        notifyChannels,
        enableKeshava: args.includes("--enable-keshava"),
        ...(selected["github-owner"] ? { githubOwner: selected["github-owner"] } : {}),
        ...(selected["github-repo"] ? { githubRepo: selected["github-repo"] } : {}),
        ...(selected["sonar-project-key"] ? { sonarProjectKey: selected["sonar-project-key"] } : {}),
        authorizePublish: args.includes("--authorize-publish"),
        authorizeDraftPr: args.includes("--authorize-draft-pr"),
      });
      console.log(`\nRun complete: ${result.runId}`);
      console.log(`Dawn Brief HTML: ${result.brief.htmlPath}`);
      console.log(`Dawn Brief MD:   ${result.brief.markdownPath}`);
    }
  } else throw new Error(`unknown command: ${command}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

/** --health namespace/service[/path] */
function parseHealth(value: string | undefined, namespaces: readonly string[]): { healthService?: { namespace: string; name: string }; healthPath?: string } {
  if (!value) return {};
  const [namespace, name, ...rest] = value.split("/");
  if (!namespace || !name || !namespaces.includes(namespace)) throw new Error("--health must be <monitored-namespace>/<service>[/path]");
  return { healthService: { namespace, name }, healthPath: `/${rest.join("/")}` };
}

function printHelp(): void {
  console.log([
    "DriftCourt — Autonomous Kubernetes Drift Monitoring (read-only)",
    "  init [--data-dir PATH] [--observer-name NAME] [--investigator-name NAME] [--steward-name NAME]",
    "  doctor",
    "  preflight",
    "  agents list | rename <observer|investigator|steward> <name>",
    "  providers set investigator <profile-id>",
    "  coding-agent check",
    "  channels list | test [--notify discord,telegram,webhook,console]",
    "  start (--duration VALUE | --continuous | --once)",
    "        --repo PATH --kube-context CTX --namespaces NS1,NS2",
    "        [--branch main] [--manifest-path k8s] [--kubeconfig PATH] [--interval 30s]",
    "        [--notify file,console,discord,telegram,webhook] [--output-dir ./runs]",
    "        [--run-id ID] [--policy FILE] [--ownership FILE] [--include-pod-metrics]",
    "        [--allow-remote-cluster] [--i-know-this-is-production]",
    "        [--enable-keshava --github-owner O --github-repo R --authorize-publish --authorize-draft-pr]",
    "  status | stop | resume <run-id>",
    "  logs <run-id> [-f] | note <run-id> TEXT | export-evidence <run-id> [--out DIR]",
    "  providers list | check",
    "  agents set <id> [--voice V] [--persona P] [--color C] | reset <id|--all> | preview <id>",
    "  start also accepts: [--watch] [--health NS/SERVICE[/PATH]]",
    "  report <run-id> [--notify discord,telegram,webhook,console]",
    "  verify-evidence <run-id>",
  ].join("\n"));
}
