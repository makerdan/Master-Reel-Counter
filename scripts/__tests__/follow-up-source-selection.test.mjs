// Read-only project instruction checks. Never invoke a task or gate write API.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("../../", import.meta.url);
const text = (path) => readFileSync(new URL(path, root), "utf8");
const normalize = (value) => value.replace(/\s+/g, " ");

test("both project instruction surfaces explicitly select canonical follow-up guidance", () => {
  for (const path of ["AGENTS.md", "replit.md"]) {
    const source = normalize(text(path));
    assert.ok(source.includes(".agents/skills/follow-up-tasks/SKILL.md"), path);
    assert.match(source, /higher-priority rules|higher-priority instructions/);
  }
  const agents = normalize(text("AGENTS.md"));
  assert.match(agents, /applicable normative reference/);
  assert.match(agents, /Do not edit `\.local` runtime copies/);
  assert.doesNotMatch(agents, /Platform-refreshed default instructions do not supersede/);
});

test("project selection retains execution admission and dedicated follow-up limits", () => {
  const source = normalize(text("AGENTS.md"));
  for (const phrase of [
    "Determine Unified and Regression Guard adoption separately",
    "applicable execution admission before implementation",
    "dedicated follow-up route", "one-shot limits", "standalone offer requirement",
    "uncertain-outcome safeguards", "No installation test may publish dummy tasks",
    "Do not overlap existing/downstream tasks",
  ]) assert.ok(source.includes(phrase), phrase);
});

test("router guidance preserves draft publication without adding an admission requirement", () => {
  const directory = ".agents/skills/skill-application-router/";
  const skill = text(directory + "SKILL.md");
  assert.match(skill, /No mandatory Remix, original receipt, new approval service, task ledger, publisher/);
  assert.doesNotMatch(skill, /seal and guard every candidate before publication/i);
  for (const path of ["AGENTS.md", "replit.md"]) {
    const instructions = text(path);
    assert.match(instructions, /UNADMITTED_NATIVE_DRAFT/);
    assert.match(instructions, /(?:without ledger writes|with no ledger writes)/);
  }

  const manifest = JSON.parse(text(directory + "PACKAGE-MANIFEST.json"));
  assert.ok(Array.isArray(manifest.files));
  const normativeFiles = manifest.files.filter((entry) => entry.role === "normative");
  assert.deepEqual(normativeFiles.map(({ path }) => path).sort(), [
    "SKILL.md",
    "references/migration-boundaries.md",
  ]);
  for (const entry of manifest.files) {
    const source = text(directory + entry.path);
    assert.equal(Buffer.byteLength(source), entry.bytes, entry.path);
    assert.equal(createHash("sha256").update(source).digest("hex"), entry.sha256, entry.path);
  }
});

test("selected follow-up identity includes the normative reference and policy tests", () => {
  const pin = JSON.parse(text("docs/validation/follow-up-tasks-pin.json"));
  const expected = "e8b956730577eddd0dc46d48f5c87b041e4047d5a47c83806ac8c34220e5aafe";
  assert.equal(pin.safetyPackageSha256, expected);
  assert.equal(pin.hostPublicationVerified, false);
  const manifest = JSON.parse(text(pin.source + "/PACKAGE-MANIFEST.json"));
  assert.deepEqual(manifest.identityFiles, [
    "SKILL.md", "reference/installation-contract.md", "tests/policy.test.mjs",
  ]);
  const closure = manifest.identityFiles.map((path) => {
    const bytes = text(pin.source + "/" + path);
    assert.equal(bytes, text(pin.snapshot + "/" + path));
    return path + "\0" + createHash("sha256").update(bytes).digest("hex") + "\n";
  }).join("");
  assert.equal(createHash("sha256").update(closure).digest("hex"), expected);
});
