import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function mergeParentCommits(root, git, invariant) {
  const result = git(root, ["rev-parse", "--git-path", "MERGE_HEAD"]);
  const gitPath = result.stdout.trim();
  invariant(gitPath && !gitPath.includes("\n"), "Git merge-parent path unavailable");
  const path = resolve(root, gitPath);

  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error(`Git merge-parent state could not be read: ${error.message}`, { cause: error });
  }
  invariant(stat.isFile() && !stat.isSymbolicLink(),
    "malformed Git merge-parent state: MERGE_HEAD is not a regular file");
  invariant(stat.size > 0 && stat.size <= 65_536,
    "malformed Git merge-parent state: invalid MERGE_HEAD size");

  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`Git merge-parent state could not be read: ${error.message}`, { cause: error });
  }
  invariant(Buffer.byteLength(contents) <= 65_536 && contents.endsWith("\n"),
    "malformed Git merge-parent state: invalid MERGE_HEAD contents");
  const parents = contents.slice(0, -1).split("\n");
  invariant(parents.length > 0 && parents.every((oid) => /^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(oid)),
    "malformed Git merge-parent state: expected full commit IDs");
  invariant(new Set(parents).size === parents.length,
    "malformed Git merge-parent state: duplicate commit ID");

  for (const oid of parents) {
    const resolved = git(root, ["rev-parse", "--verify", "--end-of-options", `${oid}^{commit}`], true);
    invariant(resolved.status === 0 && resolved.stdout.trim() === oid,
      `invalid Git merge parent commit: ${oid}`);
    const type = git(root, ["cat-file", "-t", oid], true);
    invariant(type.status === 0 && type.stdout.trim() === "commit",
      `invalid Git merge parent commit: ${oid}`);
  }
  return parents;
}
