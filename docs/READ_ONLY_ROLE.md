# Generic read-only observer role template

This is a placeholder, not a ready-to-apply role. Replace each namespace and adapt exact API group/resource names after confirming the installed Kubernetes version and organizational policy. DriftCourt never applies these manifests to a cluster. Configure a separate identity with only the necessary permissions, then verify with DriftCourt's access-review preflight.

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: driftcourt-observer
  namespace: REPLACE_WITH_MONITORED_NAMESPACE
rules:
  - apiGroups: ["apps"]
    resources: ["deployments", "statefulsets"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["services", "configmaps"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["networking.k8s.io"]
    resources: ["ingresses"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["autoscaling"]
    resources: ["horizontalpodautoscalers"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: driftcourt-observer
  namespace: REPLACE_WITH_MONITORED_NAMESPACE
subjects:
  - kind: ServiceAccount
    name: REPLACE_WITH_READ_ONLY_SERVICE_ACCOUNT
    namespace: REPLACE_WITH_MONITORED_NAMESPACE
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: driftcourt-observer
```

Namespace UID lookups and `SelfSubjectRulesReview` / `SelfSubjectAccessReview` checks are also needed for guarded preflight. Add narrowly scoped namespace `get` by `resourceNames` through a reviewed ClusterRole/RoleBinding only where the API server allows it. Optional pod metrics and service-proxy health checks need the corresponding narrowly scoped `pods` and `services/proxy` reads; they are not included in the default role. Never grant Secret or RBAC-object reads, or any cluster write verb.
