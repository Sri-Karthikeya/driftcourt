import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { validateTaskChanges } from "../src/integrations/task-validation.js";

async function withWorkspace(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-task-validation-"));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test("accepts changed YAML only when it is an allowlisted regular in-workspace file", async () => {
  await withWorkspace(async (root) => {
    await mkdir(join(root, "manifests"));
    await writeFile(join(root, "manifests/web.yaml"), "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n");
    const result = await validateTaskChanges(root, ["manifests/web.yaml"], ["manifests/web.yaml"]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.errors, []);
  });
});

test("rejects no-op, forbidden, traversal, and absolute changed paths", async () => {
  await withWorkspace(async (root) => {
    await writeFile(join(root, "web.yaml"), "kind: Deployment\n");
    assert.match((await validateTaskChanges(root, ["web.yaml"], [])).errors[0] ?? "", /no changed files/);
    const forbidden = await validateTaskChanges(root, ["web.yaml"], ["other.yaml"]);
    assert.equal(forbidden.ok, false);
    assert.match(forbidden.errors[0] ?? "", /not allowlisted/);
    const traversal = await validateTaskChanges(root, ["web.yaml"], ["../outside.yaml"]);
    assert.match(traversal.errors[0] ?? "", /unsafe changed path/);
    const absolute = await validateTaskChanges(root, ["web.yaml"], [join(root, "web.yaml")]);
    assert.match(absolute.errors[0] ?? "", /unsafe changed path/);
    const controlCharacter = await validateTaskChanges(root, ["web.yaml"], ["web.yaml\n"]);
    assert.match(controlCharacter.errors[0] ?? "", /unsafe changed path/);
    const unsafeAllowlist = await validateTaskChanges(root, ["web.yaml\n"], ["web.yaml\n"]);
    assert.match(unsafeAllowlist.errors[0] ?? "", /unsafe allowed path/);
  });
});

test("rejects malformed and duplicate-key YAML", async () => {
  await withWorkspace(async (root) => {
    await writeFile(join(root, "broken.yaml"), "kind: Deployment\nmetadata: [\n");
    const syntax = await validateTaskChanges(root, ["broken.yaml"], ["broken.yaml"]);
    assert.equal(syntax.ok, false);
    assert.match(syntax.errors[0] ?? "", /invalid YAML/);
    await writeFile(join(root, "duplicate.yml"), "kind: Deployment\nkind: Service\n");
    const duplicate = await validateTaskChanges(root, ["duplicate.yml"], ["duplicate.yml"]);
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.errors[0] ?? "", /invalid YAML/);
  });
});

test("rejects symlinks and reports missing changed paths", async () => {
  await withWorkspace(async (root) => {
    const outside = join(root, "..", "outside-task-file.yaml");
    await writeFile(outside, "kind: Deployment\n");
    try {
      await symlink(outside, join(root, "linked.yaml"));
      const linked = await validateTaskChanges(root, ["linked.yaml"], ["linked.yaml"]);
      assert.equal(linked.ok, false);
      assert.match(linked.errors[0] ?? "", /regular file/);
    } finally { await rm(outside, { force: true }); }
    const missing = await validateTaskChanges(root, ["missing.yaml"], ["missing.yaml"]);
    assert.equal(missing.ok, false);
    assert.match(missing.errors[0] ?? "", /missing/);
  });
});

test("rejects unsafe allowlist paths and deduplicates changed-file records", async () => {
  await withWorkspace(async (root) => {
    await writeFile(join(root, "web.yaml"), "kind: Deployment\n");
    const result = await validateTaskChanges(root, ["../web.yaml", "web.yaml"], ["web.yaml", "web.yaml"]);
    assert.equal(result.ok, false);
    assert.deepEqual(result.changedFiles, ["web.yaml"]);
    assert.ok(result.errors.some((error) => error.includes("unsafe allowed path")));
  });
});
