import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const legacyNormativeFiles = [
  "SKILL.md", "references/gate-maintenance.md", "references/planning-and-publication.md",
].sort();
export const normativeFiles = [
  ...legacyNormativeFiles, "references/resumable-validation.md",
].sort();
const packageContracts = new Set([
  "93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525",
  "adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5",
  "fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59",
]);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The expected digest comes from the external project pin, never the package's
// own editable manifest. safePath is injected to preserve the common boundary.
export function verifyContract(root, directory, expected, safePath) {
  // Contract closure is selected by the external pin, not an editable manifest.
  // Historical tasks retain the exact three-file closure they were sealed under.
  const files = packageContracts.has(expected) ? normativeFiles : legacyNormativeFiles;
  const rows = files.map((name) => {
    const bytes = readFileSync(safePath(root, join(directory, name)));
    return { name, hash: sha(bytes) };
  });
  const observed = sha(rows.map(({ name, hash }) => `${name}\0${hash}\n`).join(""));
  if (observed !== expected) throw new Error("normative contract mismatch (core or required reference)");
  return observed;
}
