# Investigation policy

`config/default-policy.yaml` is the conservative initial RUDRA policy, not a universal security standard. Review it with the cluster and application owners before use. It blocks privileged execution, missing non-root policy, hostPath/hostNetwork/hostPID, capabilities outside the explicit allowlist, new NodePort/LoadBalancer exposure, secret-looking values, mutable or untagged images, and removal of desired resource limits or probes.

An exception must name a rule, the exact `kind/namespace/name/fieldPath` scope, a reason, and an owner. Exceptions are never inferred from a manager name or model output. Adoption rules also require an exact resource/field scope, reason, and owner; they are intent evidence, not a safety-policy bypass. Only policy-adoptable fields with intent evidence and a unique desired manifest source file can become `ADOPT_CANDIDATE`.

The model receives only redacted evidence and the deterministic allowed-verdict set. It cannot change policy results, provenance, human-actor identity, or allowed verdicts. Provider/profile configuration contains adapter and route names only; credentials stay with the provider's own configured mechanism. An unconfigured/unsupported provider never causes a provider switch. Explicit fallback profiles, if configured, are surfaced in the verdict warning and provider metadata.

Without available audit evidence, a Kubernetes managed-fields manager is not a human identity: RUDRA keeps `humanActor` as `UNKNOWN`. A deterministic single-verdict result does not call a provider. Ambiguous results without a configured provider become `NEEDS_HUMAN`.
