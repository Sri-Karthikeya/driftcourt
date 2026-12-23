# Read-only observer role template (k0s & Kubernetes)

This template creates the dedicated read-only ServiceAccount, Role, RoleBinding, and exact-name namespace `get` ClusterRole/ClusterRoleBinding required by DriftCourt's `verifyClusterAccess` preflight guard. Replace `driftcourt-demo` with your monitored namespace(s). DriftCourt never applies these manifests to a cluster.

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: driftcourt-observer
  namespace: driftcourt-demo
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: driftcourt-observer
  namespace: driftcourt-demo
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
  namespace: driftcourt-demo
subjects:
  - kind: ServiceAccount
    name: driftcourt-observer
    namespace: driftcourt-demo
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: driftcourt-observer
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: driftcourt-observer-ns-driftcourt-demo
rules:
  - apiGroups: [""]
    resources: ["namespaces"]
    resourceNames: ["driftcourt-demo"]
    verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: driftcourt-observer-ns-driftcourt-demo
subjects:
  - kind: ServiceAccount
    name: driftcourt-observer
    namespace: driftcourt-demo
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: driftcourt-observer-ns-driftcourt-demo
```

Built-in Kubernetes / k0s `system:authenticated` rules (`system:basic-user` self-review `create` on `selfsubjectaccessreviews`, `selfsubjectrulesreviews`, `selfsubjectreviews`, and read-only `get` discovery URLs `/api`, `/apis`, `/version`, `/healthz`, `/livez`, `/readyz`, `/openapi/*`) are explicitly allowlisted by `src/security/cluster-guard.ts`.

Never grant Secret or RBAC-object reads, wildcards, or any cluster write verb (`create`, `update`, `patch`, `delete`). Optional `--include-pod-metrics` requires adding `resources: ["pods"]` with `verbs: ["get", "list", "watch"]` to the Role above.
