import assert from "node:assert/strict";
import test from "node:test";
import { execFile as execFileCallback } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { verifyClusterAccess } from "../src/security/cluster-guard.js";
import { RESOURCE_KINDS, type AccessReviewInput, type KubeClientPort, type KubernetesResource, type ListedResources, type NamespaceIdentity, type NonResourceRule, type ResourceKind, type RuleResource, type RulesResult, type WatchEvent } from "../src/collectors/kube-port.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { runDriftCourt, verifyRunEvidence, generateRunReport } from "../src/runner.js";
import { deliverDawnBrief } from "../src/notifications/registry.js";

const execFile = promisify(execFileCallback);

const BASE_RESOURCES: RuleResource[] = RESOURCE_KINDS.map((kind) => ({
  apiGroups: [kind === "Deployment" || kind === "StatefulSet" ? "apps" : kind === "Ingress" ? "networking.k8s.io" : kind === "HorizontalPodAutoscaler" ? "autoscaling" : ""],
  resources: [kind === "Deployment" ? "deployments" : kind === "StatefulSet" ? "statefulsets" : kind === "Service" ? "services" : kind === "ConfigMap" ? "configmaps" : kind === "Ingress" ? "ingresses" : "horizontalpodautoscalers"],
  verbs: ["get", "list", "watch"],
}));

const K0S_BUILTIN_RESOURCE_RULES: RuleResource[] = [
  { apiGroups: ["authorization.k8s.io"], resources: ["selfsubjectaccessreviews", "selfsubjectrulesreviews"], verbs: ["create"] },
  { apiGroups: ["authentication.k8s.io"], resources: ["selfsubjectreviews"], verbs: ["create"] },
  { apiGroups: [""], resources: ["namespaces"], resourceNames: ["driftcourt-demo"], verbs: ["get"] },
];

const K0S_BUILTIN_NON_RESOURCE_RULES: NonResourceRule[] = [
  { verbs: ["get"], nonResourceURLs: ["/api", "/api/*", "/apis", "/apis/*", "/version", "/version/", "/healthz", "/livez", "/readyz", "/openapi", "/openapi/*"] },
];

class K0sFakeKube implements KubeClientPort {
  resourceRules: RuleResource[] = [...BASE_RESOURCES, ...K0S_BUILTIN_RESOURCE_RULES];
  nonResourceRules: NonResourceRule[] | undefined = K0S_BUILTIN_NON_RESOURCE_RULES;
  nonResourceRuleCount = 1;
  writable = false;
  replicas = 2;

  contextInfo() { return { context: "driftcourt-k0s-observer", server: "https://127.0.0.1:6443", user: "driftcourt-observer" }; }
  async getNamespace(name: string): Promise<NamespaceIdentity | undefined> {
    return name === "driftcourt-demo" ? { name, uid: "ns-uid-123" } : undefined;
  }
  async listResources(kind: ResourceKind, namespace: string): Promise<ListedResources> {
    if (kind !== "Deployment" || namespace !== "driftcourt-demo") return { items: [], resourceVersion: "1" };
    return {
      items: [{
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "web", namespace: "driftcourt-demo", resourceVersion: "2" },
        spec: {
          replicas: this.replicas,
          selector: { matchLabels: { app: "web" } },
          template: {
            metadata: { labels: { app: "web" } },
            spec: { containers: [{ name: "web", image: "nginxinc/nginx-unprivileged:1.27.3" }] },
          },
        },
      }],
      resourceVersion: "2",
    };
  }
  async listPods(): Promise<readonly KubernetesResource[]> { return []; }
  async getServiceProxy(): Promise<string> { return "ok"; }
  async reviewRules(): Promise<RulesResult> {
    return {
      incomplete: false,
      resourceRules: this.resourceRules,
      nonResourceRuleCount: this.nonResourceRules ? this.nonResourceRules.length : this.nonResourceRuleCount,
      ...(this.nonResourceRules ? { nonResourceRules: this.nonResourceRules } : {}),
    };
  }
  async reviewAccess(input: AccessReviewInput): Promise<boolean> {
    if (["create", "update", "patch", "delete"].includes(input.verb)) return this.writable;
    return input.resource === "namespaces" ? input.resourceName === "driftcourt-demo" : true;
  }
  async watchResources(_k: ResourceKind, _n: string, _rv: string, _s: AbortSignal, _cb: (e: WatchEvent) => void): Promise<"closed" | "gone"> {
    return "closed";
  }
}

test("verifyClusterAccess accepts real k0s built-in discovery and self-review rules", async () => {
  const kube = new K0sFakeKube();
  const result = await verifyClusterAccess(kube, {
    contextName: "driftcourt-k0s-observer",
    namespaces: ["driftcourt-demo"],
  });
  assert.equal(result.context, "driftcourt-k0s-observer");
  assert.equal(result.namespaceUids["driftcourt-demo"], "ns-uid-123");
});

test("verifyClusterAccess still rejects secrets, wildcards, write verbs, and disallowed non-resource URLs", async () => {
  const secretKube = new K0sFakeKube();
  secretKube.resourceRules = [...BASE_RESOURCES, ...K0S_BUILTIN_RESOURCE_RULES, { apiGroups: [""], resources: ["secrets"], verbs: ["get"] }];
  await assert.rejects(() => verifyClusterAccess(secretKube, { contextName: "driftcourt-k0s-observer", namespaces: ["driftcourt-demo"] }), /secrets/);

  const wildcardUrlKube = new K0sFakeKube();
  wildcardUrlKube.nonResourceRules = [{ verbs: ["get"], nonResourceURLs: ["*"] }];
  await assert.rejects(() => verifyClusterAccess(wildcardUrlKube, { contextName: "driftcourt-k0s-observer", namespaces: ["driftcourt-demo"] }), /wildcard/);

  const metricsKube = new K0sFakeKube();
  metricsKube.nonResourceRules = [{ verbs: ["get"], nonResourceURLs: ["/metrics"] }];
  await assert.rejects(() => verifyClusterAccess(metricsKube, { contextName: "driftcourt-k0s-observer", namespaces: ["driftcourt-demo"] }), /\/metrics/);

  const opaqueNonResourceKube = new K0sFakeKube();
  opaqueNonResourceKube.nonResourceRules = undefined;
  opaqueNonResourceKube.nonResourceRuleCount = 2;
  await assert.rejects(() => verifyClusterAccess(opaqueNonResourceKube, { contextName: "driftcourt-k0s-observer", namespaces: ["driftcourt-demo"] }), /non-resource URL permissions/);

  const writableKube = new K0sFakeKube();
  writableKube.writable = true;
  await assert.rejects(() => verifyClusterAccess(writableKube, { contextName: "driftcourt-k0s-observer", namespaces: ["driftcourt-demo"] }), /may create/);
});

test("runner executes k0s scan, detects drift, writes Dawn Brief, verifies hash chain, and delivers to Discord/Telegram/Webhook", async () => {
  const received: { path: string; method: string; sig?: string }[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        method: req.method ?? "",
        ...(typeof req.headers["x-driftcourt-signature-256"] === "string" ? { sig: req.headers["x-driftcourt-signature-256"] } : {}),
      });
      res.writeHead(200, { "content-type": "application/json" });
      if ((req.url ?? "").includes("/sendMessage")) {
        res.end(JSON.stringify({ ok: true, result: { message_id: 42 } }));
      } else {
        res.end(JSON.stringify({ id: "msg-123", ok: true }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const root = await mkdtemp(join(tmpdir(), "driftcourt-runner-"));
  const repo = join(root, "repo");
  const dataDir = join(root, "private");
  const outputDir = join(root, "runs");
  await mkdir(join(repo, "k8s"), { recursive: true });
  await writeFile(join(repo, "k8s", "web.yaml"), `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: driftcourt-demo
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: nginxinc/nginx-unprivileged:1.27.3
`);
  await execFile("git", ["init", "--initial-branch=main", repo]);
  await execFile("git", ["-C", repo, "add", "."]);
  await execFile("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "init"]);

  try {
    const kube = new K0sFakeKube();
    kube.replicas = 3; // drift!

    const env: NodeJS.ProcessEnv = {
      DRIFTCOURT_DISCORD_WEBHOOK_URL: `${baseUrl}/discord`,
      DRIFTCOURT_TELEGRAM_BOT_TOKEN: "test-token",
      DRIFTCOURT_TELEGRAM_CHAT_ID: "999",
      DRIFTCOURT_TELEGRAM_API_BASE: baseUrl,
      DRIFTCOURT_WEBHOOK_URL: `${baseUrl}/hook`,
      DRIFTCOURT_WEBHOOK_SECRET: "secret-key",
    };

    const result = await runDriftCourt({
      config: { ...DEFAULT_CONFIG, dataDir },
      mode: "once",
      intervalMs: 1000,
      repository: repo,
      branch: "main",
      manifestPath: "k8s",
      kubeContext: "driftcourt-k0s-observer",
      namespaces: ["driftcourt-demo"],
      outputDir,
      notifyChannels: ["discord", "telegram", "webhook", "file"],
      kubeClient: kube,
      env,
      log: () => undefined,
    });

    assert.equal(result.brief.facts.counts.scans, 1);
    assert.equal(result.brief.facts.counts.driftScans, 1);
    assert.equal(result.brief.facts.counts.findings, 1);
    assert.equal(result.brief.facts.evidenceValid, true);
    assert.equal(result.deliveries.every((d) => d.status === "sent"), true);
    assert.ok(received.some((r) => r.path.startsWith("/discord")));
    assert.ok(received.some((r) => r.path.includes("/sendMessage")));
    assert.ok(received.some((r) => r.path === "/hook" && r.sig?.startsWith("sha256=")));

    const md = await readFile(result.brief.markdownPath, "utf8");
    assert.match(md, /DriftCourt — The Dawn Brief/);
    assert.match(md, /spec\.replicas/);

    const html = await readFile(result.brief.htmlPath, "utf8");
    assert.match(html, /DriftCourt — The Dawn Brief/);

    const verified = await verifyRunEvidence(dataDir, result.runId);
    assert.ok(verified.every((v) => v.valid));

    const regenerated = await generateRunReport(dataDir, result.runId, [], env);
    assert.equal(regenerated.brief.facts.runId, result.runId);

    const unknownDelivery = await deliverDawnBrief(result.brief, ["nonexistent-channel"], env);
    assert.equal(unknownDelivery[0]?.status, "skipped");
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
