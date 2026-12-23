export const RESOURCE_KINDS = ["Deployment", "StatefulSet", "Service", "ConfigMap", "Ingress", "HorizontalPodAutoscaler"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export interface ManagedField {
  readonly manager?: string;
  readonly operation?: string;
  readonly time?: string;
  readonly subresource?: string;
}
export interface KubernetesResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<{
    name: string;
    namespace?: string;
    uid?: string;
    resourceVersion?: string;
    labels?: Readonly<Record<string, string>>;
    annotations?: Readonly<Record<string, string>>;
    managedFields?: readonly ManagedField[];
  }>;
  readonly spec?: unknown;
  readonly status?: unknown;
  readonly [key: string]: unknown;
}
export interface NamespaceIdentity { readonly name: string; readonly uid: string }
export interface ClusterContextInfo { readonly context: string; readonly server: string; readonly user?: string }
export interface ListedResources { readonly items: readonly KubernetesResource[]; readonly resourceVersion?: string }
export interface RuleResource { readonly verbs: readonly string[]; readonly apiGroups: readonly string[]; readonly resources: readonly string[]; readonly resourceNames?: readonly string[] }
export interface NonResourceRule { readonly verbs: readonly string[]; readonly nonResourceURLs: readonly string[] }
export interface RulesResult { readonly incomplete: boolean; readonly evaluationError?: string; readonly resourceRules: readonly RuleResource[]; readonly nonResourceRuleCount: number; readonly nonResourceRules?: readonly NonResourceRule[] }
export interface AccessReviewInput { readonly namespace?: string; readonly verb: string; readonly group: string; readonly resource: string; readonly resourceName?: string }
export type WatchEvent = Readonly<{ type: "ADDED" | "MODIFIED" | "DELETED" | "BOOKMARK" | "ERROR"; object: unknown }>;

export interface KubeClientPort {
  contextInfo(): ClusterContextInfo;
  getNamespace(name: string): Promise<NamespaceIdentity | undefined>;
  listResources(kind: ResourceKind, namespace: string): Promise<ListedResources>;
  listPods(namespace: string): Promise<readonly KubernetesResource[]>;
  getServiceProxy(namespace: string, service: string, path: string): Promise<string>;
  reviewRules(namespace: string): Promise<RulesResult>;
  reviewAccess(input: AccessReviewInput): Promise<boolean>;
  watchResources(kind: ResourceKind, namespace: string, resourceVersion: string, signal: AbortSignal, onEvent: (event: WatchEvent) => void): Promise<"closed" | "gone">;
}

