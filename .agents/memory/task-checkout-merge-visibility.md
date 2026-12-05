---
name: Task checkout merge visibility
description: Merged-task notifications do not prove that the assigned task checkout includes those changes.
---

Compare the assigned checkout's source and lockfile with the expected fixes before assuming that merged-task notifications have updated its code.

**Why:** A retry after dependency-repair tasks were reported merged still used the older vulnerable versions in both the checkout's lockfile and installed packages. The notifications alone did not establish code availability in that task environment.

**How to apply:** When retrying after other tasks merge, inspect the relevant files and installed-versus-locked versions. Report a checkout synchronization prerequisite rather than repeatedly testing the same old snapshot or silently replacing unrelated dependencies.

Merged status also does not establish availability of environment-local sealed
plan files in main. Check those separately before historical continuation.

**Why:** merged records have remained accessible while their local plan files
were absent; native completion did not supply that execution prerequisite.

**How to apply:** use the existing exact-plan recovery route only for the
affected task when continuation is authorized. Do not re-provision its identity,
copy an isolated ledger or declare other tasks blocked because its file is absent.

Do not tell the owner to refresh a task's connection to Main unless an actual
supported control has been verified.

**Why:** The owner reported that no such refresh route was available after
internal task-to-Main Git access was denied. Repeating that instruction did not
give them an actionable remedy.

**How to apply:** Distinguish internal shared-repository access from GitHub
access, stop repeating denied fetches without changed conditions, and describe
the unavailable capability plainly rather than inventing a user-facing repair.

Raw Git access failure does not establish that every supported Main
synchronization route is unavailable.

**Why:** The authorized task-completion process subsequently synchronized with
Main and exposed a normal file conflict even though direct SSH fetches had
returned permission denied. Its supported conflict-resolution callback completed
that synchronization.

**How to apply:** Report the boundary actually observed: direct fetch failed.
When legitimate task completion or another documented platform operation requests
conflict resolution, follow that supported route and preserve both sides. Do not
claim it is unavailable based only on SSH, or mark unfinished work complete merely
to force synchronization.

A completed source rebase does not prove the task's development database has
received newly merged main migrations.

**Why:** Rebased ORM inserts referenced new columns absent from development.
Photo integration tests using that database, or cloning its tables, failed even
though the owned-database schema reconstruction and TypeScript checks passed.

**How to apply:** Inspect missing-column metadata in the explicitly development
database and apply the reviewed development migrations when appropriate. Keep
production untouched; do not weaken assertions or excuse failures as flaky.
