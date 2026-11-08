---
name: Staged snapshots for sharded registries
description: Preserve the exact staged Git tree when merge-checking nested registry shards.
---

For staged merge checks on a sharded registry, resolve and inspect the staged tree itself rather than validating working-tree files. A directory is not a Git index entry; staged contents are leaf paths, so a directory path passed to `git checkout-index` may fail. Use a tree-object snapshot, extract only the relevant registry paths, stream its entries, and reject unsupported file modes such as symlinks.

**Why:** Merge protection must compare the proposed staged bytes, including nested additions and deletions, without loading the whole repository or accidentally accepting unstaged working-tree data.

**How to apply:** Use this when implementing staged validation for any nested append-only store or content-addressed object tree.
