// Text-artifact tests only; no workspace-source access or runtime mutations.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const core = await readFile(new URL("../SKILL.md", import.meta.url), "utf8");
const optional = await readFile(new URL("../references/optional-pipeline.md", import.meta.url), "utf8");
const normalize = s => s.replace(/\s+/g, " ");
const c=normalize(core), o=normalize(optional);
function contains(source, phrases) {
  for(const p of phrases) assert.ok(source.includes(p), p);
}
test("stable identity and narrow optional trigger",()=>{
  assert.match(core,/^---\nname: skill-mirror-sync\n/);
  contains(c,["Not a prerequisite for ordinary skill use",
    "Do not add this skill to every project"]);
});
test("ordinary canonical and platform skills do not need workspace source",()=>{
  contains(c,["An unset `WORKSPACE_SKILLS_SOURCE` does not block project-authored skills",
    "platform-provided system skills", "Do not invent a manifest requirement",
    "No independent reviewer, original receipt"]);
});
test("runtime-managed copies are not install destinations or authority",()=>{
  contains(c,["Do not edit, delete, replace or reverse-promote `.local/custom_skills/`",
    "Do not edit platform-managed `.local/skills/`", "Do not fabricate platform metadata"]);
});
test("source selection does not claim higher-priority override or propagation",()=>{
  contains(c,["does not override higher-priority rules or live tool schemas",
    "cannot guarantee that the platform stops loading its own skill",
    "does not prove future Agent compliance"]);
});
test("retirement depends on consumers and does not perform automatic cleanup",()=>{
  contains(c,["trace actual imports, CLI entries", "Unknown consumers mean defer removal",
    "Never automatically clean projections", "Do not remove a live or uncertain lock",
    "ignore rules", "Do not silently remove an existing gate"]);
});
test("optional adopted pipeline retains transaction and loading safety",()=>{
  contains(o,["No invented source or fallback", "SHA-256 path-and-byte fingerprints",
    "Preserve live or uncertain locks", "atomic/race-safe",
    "guarded renames with backup and rollback", "final validation immediately before loading"]);
});
test("status is limited to metadata and cannot certify actual loading",()=>{
  contains(o,["Status compares metadata, not actual Agent loading",
    "parity is unknown", "a fixture cannot supply it",
    "Never create the sidecar"]);
});
test("optional pipeline cannot become a universal source gate",()=>{
  contains(o,["not a reason to install such a pipeline", "not unrelated project-authored skills"]);
  assert.doesNotMatch(c,/Before loading any skill, require WORKSPACE_SKILLS_SOURCE/);
});
