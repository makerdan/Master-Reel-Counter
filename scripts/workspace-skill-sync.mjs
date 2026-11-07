#!/usr/bin/env node
/**
 * Optional read-only workspace source / runtime sidecar diagnostic.
 * Metadata parity is not proof of runtime body equality or Agent loading.
 * Ordinary canonical and system skill use does not depend on this helper.
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MIRROR = resolve(ROOT, ".local/custom_skills");
const STATUS_FORMAT = "workspace-skill-metadata/v1";
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REVISION_RE = /\S/;

export const STATUS_EXIT_CODES = Object.freeze({
  pass: 0, mismatch: 1, "unavailable-source": 2, "missing-mirror": 3,
});

export class WorkspaceSkillSyncError extends Error {
  constructor(code) {
    super(code);
    this.name = "WorkspaceSkillSyncError";
    this.code = code;
  }
}
function fail(code) { throw new WorkspaceSkillSyncError(code); }
function assertSlug(value) {
  if (typeof value !== "string" || value.length > 128 || !SLUG_RE.test(value)) fail("invalid-skill-id");
  return value;
}
function assertRegular(path, code = "unsafe-file") {
  let stat;
  try { stat = lstatSync(path); } catch { fail("unavailable-source"); }
  if (!stat.isFile() || stat.isSymbolicLink()) fail(code);
  return stat;
}
function assertDirectory(path, code = "invalid-directory") {
  let stat;
  try { stat = lstatSync(path); } catch { fail(code); }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail(code);
}
function assertRelativePath(value) {
  if (typeof value !== "string" || !value || value.includes("\\") ||
      value.startsWith("/") || value.split("/").some((part) => !part || part === "." || part === "..")) {
    fail("invalid-entry");
  }
}
function assertPathWithoutSymlinks(path, code) {
  const absolute = resolve(path);
  let current = "/";
  for (const part of absolute.split("/").filter(Boolean)) {
    current = join(current, part);
    let stat;
    try { stat = lstatSync(current); } catch (error) {
      if (error?.code === "ENOENT") return false;
      fail(code);
    }
    if (stat.isSymbolicLink()) fail(code);
    if (!stat.isDirectory() && current !== absolute) fail(code);
  }
  return true;
}
function readRevision(source) {
  const path = join(source, ".workspace-revision");
  assertRegular(path);
  const revision = readFileSync(path, "utf8").trim();
  if (!REVISION_RE.test(revision)) fail("unavailable-source");
  return revision;
}
function hashEntries(entries) {
  const hash = createHash("sha256");
  for (const entry of entries) {
    hash.update(entry.path, "utf8");
    hash.update(Buffer.from([0]));
    hash.update(entry.bytes);
    hash.update(Buffer.from([0]));
  }
  return hash.digest("hex");
}
function walkSkill(skillPath, skillId) {
  const entries = [];
  const walk = (directory, prefix) => {
    let names;
    try { names = readdirSync(directory).sort((a, b) => a.localeCompare(b)); }
    catch { fail("unavailable-source"); }
    for (const name of names) {
      const absolute = join(directory, name);
      const relativePath = prefix ? `${prefix}/${name}` : name;
      assertRelativePath(relativePath);
      let stat;
      try { stat = lstatSync(absolute); } catch { fail("unavailable-source"); }
      if (stat.isSymbolicLink()) fail("unsafe-file");
      if (stat.isDirectory()) walk(absolute, relativePath);
      else if (stat.isFile()) {
        const bytes = readFileSync(absolute);
        entries.push({
          path: relativePath, bytes,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          size: bytes.length,
        });
      } else fail("unsafe-file");
    }
  };
  walk(skillPath, "");
  entries.sort((a, b) => a.path.localeCompare(b.path));
  if (!entries.some((entry) => entry.path === "SKILL.md")) fail("missing-entry");
  return { skillId, fingerprint: hashEntries(entries), files: entries };
}
export function readSourceSnapshot() {
  const configured = process.env.WORKSPACE_SKILLS_SOURCE;
  if (!configured) fail("unavailable-source");
  const source = resolve(configured);
  if (!assertPathWithoutSymlinks(source, "unavailable-source")) fail("unavailable-source");
  assertDirectory(source, "unavailable-source");
  const revision = readRevision(source);
  let names;
  try { names = readdirSync(source).sort((a, b) => a.localeCompare(b)); }
  catch { fail("unavailable-source"); }
  const skills = [];
  for (const name of names) {
    if (name === ".workspace-revision") continue;
    const absolute = join(source, name);
    let stat;
    try { stat = lstatSync(absolute); } catch { fail("unavailable-source"); }
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail("unexpected-source-entry");
    assertSlug(name);
    skills.push(walkSkill(absolute, name));
  }
  skills.sort((a, b) => a.skillId.localeCompare(b.skillId));
  if (!skills.length) fail("no-skills");
  return { sourceRevision: revision, skills };
}
export function mirrorStatus(skillId) {
  // Reject invalid identifiers before accessing any configured filesystem path.
  try { assertSlug(skillId); } catch { return { outcome: "mismatch", code: 1 }; }
  let snapshot;
  try { snapshot = readSourceSnapshot(); }
  catch { return { outcome: "unavailable-source", code: 2 }; }
  const skill = snapshot.skills.find((candidate) => candidate.skillId === skillId);
  if (!skill) return { outcome: "mismatch", code: 1 };
  const expected = {
    format: STATUS_FORMAT, skillId,
    sourceRevision: snapshot.sourceRevision, fingerprint: skill.fingerprint,
  };
  try {
    const root = resolve(process.env.WORKSPACE_SKILLS_MIRROR_DIR || DEFAULT_MIRROR);
    const skillPath = join(root, skillId);
    const sidecar = join(skillPath, ".workspace-skill-metadata.json");
    for (const path of [root, skillPath, sidecar]) {
      if (!assertPathWithoutSymlinks(path, "mismatch")) return { outcome: "missing-mirror", code: 3 };
    }
    assertDirectory(root, "mismatch");
    assertDirectory(skillPath, "mismatch");
    // Sidecars are tiny metadata, never a route for reading arbitrary large files.
    if (assertRegular(sidecar, "mismatch").size > 16_384) fail("mismatch");
    const actual = JSON.parse(readFileSync(sidecar, "utf8"));
    const exact = actual && Object.keys(actual).length === Object.keys(expected).length &&
      Object.keys(expected).every((key) => actual[key] === expected[key]);
    return exact ? { outcome: "pass", code: 0 } : { outcome: "mismatch", code: 1 };
  } catch { return { outcome: "mismatch", code: 1 }; }
}
function main(argv) {
  // Retired operations fail before resolving a source, projection or lock.
  if (argv[0] !== "status") fail("invalid-command");
  if (argv.length < 3 || argv.length > 4) fail("invalid-argument");
  let skill, json = false;
  for (let index = 1; index < argv.length; index++) {
    if (argv[index] === "--skill" && skill === undefined) skill = assertSlug(argv[++index]);
    else if (argv[index] === "--json" && !json) json = true;
    else fail("invalid-argument");
  }
  assertSlug(skill);
  const result = mirrorStatus(skill);
  if (json) console.log(JSON.stringify({ skill, outcome: result.outcome }));
  else console.log(`[workspace-skill] ${result.outcome}: ${skill}`);
  return result.code;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) {
    const code = error instanceof WorkspaceSkillSyncError ? error.code : "internal-error";
    console.error(`[workspace-skill] FAIL ${code}.`);
    process.exitCode = 1;
  }
}
