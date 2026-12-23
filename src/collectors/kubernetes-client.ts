import { AppsV1Api, AuthorizationV1Api, AutoscalingV2Api, CoreV1Api, KubeConfig, NetworkingV1Api, Watch } from "@kubernetes/client-node";
import type { AccessReviewInput, ClusterContextInfo, KubeClientPort, KubernetesResource, ListedResources, NamespaceIdentity, ResourceKind, RuleResource, RulesResult, WatchEvent } from "./kube-port.js";

const KUBE_PATHS: Record<ResourceKind, (namespace: string) => string> = {
  Deployment: (namespace) => `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments`,
  StatefulSet: (namespace) => `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/statefulsets`,
  Service: (namespace) => `/api/v1/namespaces/${encodeURIComponent(namespace)}/services`,
  ConfigMap: (namespace) => `/api/v1/namespaces/${encodeURIComponent(namespace)}/configmaps`,
  Ingress: (namespace) => `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses`,
  HorizontalPodAutoscaler: (namespace) => `/apis/autoscaling/v2/namespaces/${encodeURIComponent(namespace)}/horizontalpodautoscalers`,
};

const KUBE_API_VERSIONS: Record<ResourceKind, string> = {
  Deployment: "apps/v1", StatefulSet: "apps/v1", Service: "v1", ConfigMap: "v1",
  Ingress: "networking.k8s.io/v1", HorizontalPodAutoscaler: "autoscaling/v2",
};

/** Read-only adapter. It deliberately exposes no resource create/update/patch/delete methods. */
export class KubernetesClient implements KubeClientPort {
  readonly #config: KubeConfig;
  readonly #core: CoreV1Api;
  readonly #apps: AppsV1Api;
  readonly #networking: NetworkingV1Api;
  readonly #autoscaling: AutoscalingV2Api;
  readonly #authorization: AuthorizationV1Api;

  constructor(contextName?: string, kubeconfigPath?: string) {
    this.#config = new KubeConfig();
    if (kubeconfigPath) this.#config.loadFromFile(kubeconfigPath);
    else this.#config.loadFromDefault();
    if (contextName) {
      if (!this.#config.getContextObject(contextName)) throw new Error(`Kubernetes context not found: ${contextName}`);
      this.#config.setCurrentContext(contextName);
    }
    this.#core = this.#config.makeApiClient(CoreV1Api);
    this.#apps = this.#config.makeApiClient(AppsV1Api);
    this.#networking = this.#config.makeApiClient(NetworkingV1Api);
    this.#autoscaling = this.#config.makeApiClient(AutoscalingV2Api);
    this.#authorization = this.#config.makeApiClient(AuthorizationV1Api);
  }

  contextInfo(): ClusterContextInfo {
    const context = this.#config.getCurrentContext();
    const cluster = this.#config.getCurrentCluster();
    const user = this.#config.getCurrentUser();
    return { context, server: cluster?.server ?? "", ...(user?.name ? { user: user.name } : {}) };
  }

  async getNamespace(name: string): Promise<NamespaceIdentity | undefined> {
    const namespace = await this.#core.readNamespace({ name });
    const uid = namespace.metadata?.uid;
    return typeof uid === "string" && uid.length > 0 ? { name, uid } : undefined;
  }

  async listResources(kind: ResourceKind, namespace: string): Promise<ListedResources> {
    const listed = await this.#list(kind, namespace);
    // API servers omit apiVersion/kind on List items, so restore them for matching.
    const apiVersion = KUBE_API_VERSIONS[kind];
    return { ...listed, items: listed.items.map((item) => Object.assign(item, { apiVersion, kind })) };
  }

  async #list(kind: ResourceKind, namespace: string): Promise<ListedResources> {
    switch (kind) {
      case "Deployment": return toListed(await this.#apps.listNamespacedDeployment({ namespace }));
      case "StatefulSet": return toListed(await this.#apps.listNamespacedStatefulSet({ namespace }));
      case "Service": return toListed(await this.#core.listNamespacedService({ namespace }));
      case "ConfigMap": return toListed(await this.#core.listNamespacedConfigMap({ namespace }));
      case "Ingress": return toListed(await this.#networking.listNamespacedIngress({ namespace }));
      case "HorizontalPodAutoscaler": return toListed(await this.#autoscaling.listNamespacedHorizontalPodAutoscaler({ namespace }));
    }
  }

  async listPods(namespace: string): Promise<readonly KubernetesResource[]> {
    const result = await this.#core.listNamespacedPod({ namespace });
    return result.items as unknown as KubernetesResource[];
  }

  getServiceProxy(namespace: string, service: string, path: string): Promise<string> {
    return this.#core.connectGetNamespacedServiceProxy({ name: service, namespace, path });
  }

  async reviewRules(namespace: string): Promise<RulesResult> {
    const result = await this.#authorization.createSelfSubjectRulesReview({ body: { spec: { namespace } } });
    const status = result.status;
    const resourceRules: RuleResource[] = (status?.resourceRules ?? []).map((rule) => ({
      verbs: rule.verbs ?? [], apiGroups: rule.apiGroups ?? [], resources: rule.resources ?? [],
      ...(rule.resourceNames ? { resourceNames: rule.resourceNames } : {}),
    }));
    const nonResourceRules = (status?.nonResourceRules ?? []).map((rule) => ({
      verbs: rule.verbs ?? [],
      nonResourceURLs: rule.nonResourceURLs ?? [],
    }));
    return {
      incomplete: status?.incomplete ?? true,
      ...(status?.evaluationError ? { evaluationError: status.evaluationError } : {}),
      resourceRules,
      nonResourceRuleCount: nonResourceRules.length,
      nonResourceRules,
    };
  }

  async reviewAccess(input: AccessReviewInput): Promise<boolean> {
    const result = await this.#authorization.createSelfSubjectAccessReview({
      body: { spec: { resourceAttributes: {
        ...(input.namespace ? { namespace: input.namespace } : {}),
        verb: input.verb,
        group: input.group,
        resource: input.resource,
        ...(input.resourceName ? { name: input.resourceName } : {}),
      } } },
    });
    return result.status?.allowed ?? false;
  }

  watchResources(kind: ResourceKind, namespace: string, resourceVersion: string, signal: AbortSignal, onEvent: (event: WatchEvent) => void): Promise<"closed" | "gone"> {
    return new Promise((resolve) => {
      let finished = false;
      let controller: AbortController | undefined;
      const finish = (result: "closed" | "gone") => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", onAbort);
        if (result === "gone") controller?.abort();
        resolve(result);
      };
      const onAbort = () => finish("closed");
      if (signal.aborted) { resolve("closed"); return; }
      signal.addEventListener("abort", onAbort, { once: true });
      const watcher = new Watch(this.#config);
      void watcher.watch(KUBE_PATHS[kind](namespace), { watch: true, allowWatchBookmarks: true, resourceVersion, timeoutSeconds: 300 }, (phase: string, object: unknown) => {
        const type = phase as WatchEvent["type"];
        const event: WatchEvent = { type, object };
        onEvent(event);
        if (type === "ERROR" && isGone(object)) finish("gone");
      }, (error: unknown) => finish(isGone(error) ? "gone" : "closed")).then((abortController) => {
        controller = abortController;
        if (finished || signal.aborted) abortController.abort();
      }).catch((error: unknown) => finish(isGone(error) ? "gone" : "closed"));
    });
  }
}

function toListed(value: { readonly items?: readonly unknown[]; readonly metadata?: { readonly resourceVersion?: string } }): ListedResources {
  return {
    items: (value.items ?? []) as readonly KubernetesResource[],
    ...(value.metadata?.resourceVersion ? { resourceVersion: value.metadata.resourceVersion } : {}),
  };
}
function isGone(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const object = value as Record<string, unknown>;
  return object.code === 410 || object.statusCode === 410 || object.reason === "Expired" || object.reason === "Gone";
}
