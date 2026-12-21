import { chmod, mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const secretPatterns = [
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(?:Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
  /((?:token|secret|password|webhook|api[_-]?key)\s*[:=]\s*)[^\s,;"']+/gi,
];
export function createRedactor(knownSecrets: readonly string[] = []) {
  const secrets = knownSecrets.filter((secret) => secret.length > 0).sort((a, b) => b.length - a.length);
  return (input: unknown): string => {
    let text = typeof input === "string" ? input : JSON.stringify(input) ?? String(input);
    for (const secret of secrets) text = text.split(secret).join("[REDACTED]");
    for (const pattern of secretPatterns) text = text.replace(pattern, (_match, prefix: string | undefined) => `${prefix ?? ""}[REDACTED]`);
    return text;
  };
}

export async function ensurePrivateDir(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new TypeError("private data directory must be an absolute path");
  const target = resolve(path);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await chmod(target, 0o700);
  return realpath(target);
}
export function assertWithin(root: string, target: string): void {
  const base = resolve(root);
  const candidate = resolve(target);
  const rel = relative(base, candidate);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`path is outside allowed root: ${target}`);
}
export function privatePath(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
export function parentDir(path: string): string { return dirname(path); }
