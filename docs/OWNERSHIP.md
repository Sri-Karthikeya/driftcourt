# Ownership metadata

Ownership rules are field-scoped and never identify a human. Kubernetes `managedFields` provides manager, operation, timestamp, and optional subresource; it does not prove which person made a change. Without audit evidence, `humanActor` remains `UNKNOWN`.

`config/ownership.yaml` contains disabled placeholders (`__REPLACE_ME__`). Before replacing one, inspect the relevant object with `kubectl get <resource> -o yaml --show-managed-fields` in a separately authorized, read-only session and confirm the exact manager string with the cluster owner. Never infer a manager from a product name. A rule for one field does not make the entire resource controller-managed.
