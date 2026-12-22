import { lstat, readFile, realpath } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseAllDocuments } from "yaml";

export interface TaskValidationResult {
  readonly ok: boolean;
  readonly changedFiles: readonly string[];
  readonly errors: readonly string[];
}

/** Checks a worker's changed-path set and parses every changed YAML document. */
export async function validateTaskChanges(
  workspace: string,
  allowedFiles: readonly string[],
  changedFiles: readonly string[],
): Promise<TaskValidationResult> {
  const root = await realpath(resolve(workspace));
  const errors: string[] = [];
  const allowed = new Set<string>();
  for (const file of allowedFiles) {
    if (!isSafeRelativePath(file)) {
      errors.push(`unsafe allowed path: ${file}`);
      continue;
    }
    allowed.add(file);
  }
  const uniqueFiles = [...new Set(changedFiles)].sort((a, b) => a.localeCompare(b));
  if (uniqueFiles.length === 0) errors.push("task produced no changed files");
  for (const file of uniqueFiles) {
    if (!isSafeRelativePath(file)) {
      errors.push(`unsafe changed path: ${file}`);
      continue;
    }
    if (!allowed.has(file)) {
      errors.push(`changed path is not allowlisted: ${file}`);
      continue;
    }
    const absolute = resolve(root, file);
    if (!isWithin(root, absolute)) {
      errors.push(`changed path escapes workspace: ${file}`);
      continue;
    }
    try {
      const info = await lstat(absolute);
      if (info.isSymbolicLink() || !info.isFile()) {
        errors.push(`changed path is not a regular file: ${file}`);
        continue;
      }
      const actual = await realpath(absolute);
      if (!isWithin(root, actual)) {
        errors.push(`changed path resolves outside workspace: ${file}`);
        continue;
      }
      if (extname(file).toLowerCase() === ".yaml" || extname(file).toLowerCase() === ".yml") {
        const documents = parseAllDocuments(await readFile(actual, "utf8"), { uniqueKeys: true });
        for (const [index, document] of documents.entries()) {
          for (const issue of document.errors) errors.push(`invalid YAML in ${file} document ${index + 1}: ${issue.message}`);
        }
      }
    } catch (error) {
      errors.push(error instanceof Error && "code" in error && error.code === "ENOENT"
        ? `changed file is missing: ${file}`
        : `could not validate changed file: ${file}`);
    }
  }
  return { ok: errors.length === 0, changedFiles: uniqueFiles, errors };
}

function isSafeRelativePath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && !/^[A-Za-z]:/.test(path) && !path.includes(String.fromCharCode(92)) && !/[\x00-\x1f\x7f]/.test(path) && !path.includes("\\") &&
    path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
