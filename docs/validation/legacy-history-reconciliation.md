# Legacy history reconciliation

Owner-authorized Gate maintenance for the completion merge; this is not
application admission or a new validation PASS.

The partitioned registry and its immutable migration archive remain authoritative.
The worker's complete legacy snapshot is independently fingerprinted. The supported
maintenance command imports only identities absent from the destination. Existing
identities must already contain the source chain as an exact prefix; divergent or
longer source chains are rejected rather than overwriting destination history.
No identity, tombstone, seal, tier, plan, event digest, or run result is synthesized.

```
node scripts/unified-gate.mjs import-legacy-history \
  --source <project-relative-legacy-json> --sha256 <exact-source-sha256>
```

The source is restricted to a regular, non-symlink project file, at most 256 MiB.
The command holds the existing writer lock, validates the entire source and
destination, checks historical pins and claims, and detects all file collisions
before writes. It preserves main's descriptor, migration manifest, immutable
archive and existing history bytes.

A source-digest-bound staging journal blocks ordinary gate operations during
an interrupted import. Retry the same command with the same source to finish.
Recovery accepts only the exact source-derived bytes already copied; it never
deletes or overwrites conflicting files. Do not remove the staging journal manually.

## Regression Guard
**Covers:** Loss of either branch's task history, altered chains or bindings,
claim collisions, wrong source input, and interrupted import accepting corruption.
**Test location:** `scripts/__tests__/unified-gate.test.mjs`, legacy history import cases.
**What it checks:** Exact chain/identity union and unchanged destination source
binding; idempotency; rejection before writes for invalid inputs; blocked ordinary
operations after interruption; same-source recovery and corruption rejection.

Maintenance results and actual completion acceptance are reported separately.
The earlier application `test-heavy` PASS remains evidence for its recorded target,
not a claim that the reconciled target has passed.

## Observed maintenance evidence

- The complete related maintenance suite passed: 70 tests, zero failures, in
  147.1 seconds. The first focused run exposed the partial-store read gap;
  the read path was repaired and both focused and complete suites passed.
- Imported the exact worker snapshot with SHA-256
  `2bff4b669042f065dba367ad599bfe7c7416202e523cef916191408de20cebcb`.
  One existing identity was transferred, not minted:
  `8bb013b9-ac33-4381-9c53-2509bc97a5f1`.
- Exact logical comparisons against both the worker snapshot and main's
  immutable archive succeeded. The union contains 62 task identities and
  62 permanent tombstones; neither side's history was shortened or replaced.
- The global preservation check returned `READY`. Main's archive, descriptor
  and migration manifest remain unchanged. No baseline, tier, or seal changed.
- The imported task retains revision 3 and its recorded full-tier `PASS`,
  run `e437ac6d-f578-471d-8b7f-40d2e3030276`. This import does not convert that
  historical result into a new run or claim completion of the ongoing merge.

The supported rebase subsequently completed through three conflict rounds.
Each replayed legacy registry was compared against the union before retaining
the partitioned descriptor. The final related maintenance suite passed
**71 tests, zero failures, zero skips**, in 138.4 seconds. The final global
preservation check was `READY` with 62 identities and tombstones; both complete
source histories still compare exactly. No root `.merge_file_*` artifacts or
active rebase remain. Completion validation/review of the application remains
the responsibility of the supported task-completion callback.
