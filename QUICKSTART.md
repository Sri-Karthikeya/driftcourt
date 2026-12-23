# DriftCourt — Plug-and-Play Quickstart (Ubuntu 24.04 + k0s)

DriftCourt monitors your Kubernetes cluster in **strict read-only mode**, compares live state against your Git manifests, investigates every finding deterministically (`GARUDA → RUDRA → KESHAVA`), verifies tamper-evident hash-chained evidence logs, and delivers **The Dawn Brief** (`facts.json`, `dawn-brief.md`, `dawn-brief.html`) to your chosen medium (`discord`, `telegram`, `webhook`, `console`, `file`).

## 1. Install & build DriftCourt

```bash
cd driftcourt
npm ci
npm run build
npm link
driftcourt init
```

## 2. Configure notification medium(s) (optional)

Copy the variables you need from `.env.example` into `~/.driftcourt/.env`:

```bash
chmod 600 ~/.driftcourt/.env
nano ~/.driftcourt/.env
```

Check & test your channel(s):

```bash
driftcourt channels list
driftcourt channels test --notify console
# Or test Discord / Telegram / Webhook:
driftcourt channels test --notify discord
driftcourt channels test --notify telegram
driftcourt channels test --notify webhook
```

## 3. Set up single-node k0s with strict read-only RBAC

```bash
# Install and start k0s
curl -sSLf https://get.k0s.sh | sudo sh
sudo k0s install controller --single
sudo k0s start
sudo k0s status

# Create demo namespace & Deployment
sudo k0s kubectl create namespace driftcourt-demo
sudo k0s kubectl apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: driftcourt-demo
spec:
  replicas: 2
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      securityContext: { runAsNonRoot: true, runAsUser: 10001 }
      containers:
        - name: web
          image: nginxinc/nginx-unprivileged:1.27.3
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true }
          ports: [{ containerPort: 8080 }]
          resources:
            requests: { cpu: 50m, memory: 64Mi }
            limits: { cpu: 200m, memory: 128Mi }
          readinessProbe: { httpGet: { path: /, port: 8080 } }
          livenessProbe: { httpGet: { path: /, port: 8080 } }
EOF

# Apply the read-only ServiceAccount, Role, RoleBinding, and exact-name Namespace ClusterRole/Binding
# (exact YAML is also in docs/READ_ONLY_ROLE.md)
```

Create a dedicated mode-0600 kubeconfig (`~/.driftcourt/kubeconfig-observer`):

```bash
mkdir -p ~/.driftcourt && chmod 700 ~/.driftcourt
CA_DATA=$(sudo k0s kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')
SERVER=$(sudo k0s kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}')
TOKEN=$(sudo k0s kubectl -n driftcourt-demo create token driftcourt-observer --duration=24h)
cat > ~/.driftcourt/kubeconfig-observer <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: driftcourt-k0s
    cluster:
      certificate-authority-data: ${CA_DATA}
      server: ${SERVER}
users:
  - name: driftcourt-observer
    user:
      token: ${TOKEN}
contexts:
  - name: driftcourt-k0s-observer
    context:
      cluster: driftcourt-k0s
      user: driftcourt-observer
      namespace: driftcourt-demo
current-context: driftcourt-k0s-observer
EOF
chmod 600 ~/.driftcourt/kubeconfig-observer
```

## 4. Run DriftCourt

### Quick single scan (smoke test)
```bash
driftcourt start --once \
  --repo /path/to/your-manifests-repo \
  --branch main \
  --manifest-path k8s \
  --kubeconfig ~/.driftcourt/kubeconfig-observer \
  --kube-context driftcourt-k0s-observer \
  --namespaces driftcourt-demo \
  --notify console,file
```

### Timed run (e.g. 6 hours Night Shift) + send Dawn Brief to Discord/Telegram/Webhook
```bash
driftcourt start --duration 6h --interval 30s \
  --repo /path/to/your-manifests-repo \
  --branch main \
  --manifest-path k8s \
  --kubeconfig ~/.driftcourt/kubeconfig-observer \
  --kube-context driftcourt-k0s-observer \
  --namespaces driftcourt-demo \
  --notify discord,file
```

### Continuous / infinite monitoring (stop anytime with Ctrl+C to finalize & send the report)
```bash
driftcourt start --continuous --interval 30s \
  --repo /path/to/your-manifests-repo \
  --branch main \
  --manifest-path k8s \
  --kubeconfig ~/.driftcourt/kubeconfig-observer \
  --kube-context driftcourt-k0s-observer \
  --namespaces driftcourt-demo \
  --notify telegram,file
```

### Re-generate or re-send a report & verify evidence
```bash
driftcourt verify-evidence <RUN_ID>
driftcourt report <RUN_ID> --notify discord
```
