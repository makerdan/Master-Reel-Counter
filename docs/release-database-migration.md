# Release database migration prerequisite

The managed Clerk release candidate uses an isolated PostgreSQL database. By
default, the release build connects through the publishing `DATABASE_URL`,
creates a uniquely named, run-owned database, and removes it after all candidate
processes stop. The publishing credential must therefore be able to connect to
the `postgres` administrative database and create, terminate connections to,
and drop databases.

Operators may instead provide `RELEASE_SMOKE_DATABASE_URL` as an explicit,
already-isolated target. An explicit target is validated and is never replaced,
inherited from `DATABASE_URL`, or dropped by the release harness.

Target selection and automatic-database capability checks happen before
compilation or Clerk activity. The selected target is passed only to schema
preparation, candidate startup, and smoke fixtures. `DATABASE_URL` remains the
protected publication target used for isolation comparison and administration.
Success, setup failures, candidate failures, browser failures, and handled
termination all stop child processes before removing an automatically created
database. Creation or cleanup failure blocks release with a bounded,
credential-free diagnostic; the harness never falls back to publication data.

Teardown confirms that its own candidate and proxy children have exited (with
bounded forced termination when necessary) before database cleanup starts.
External PID environment values are not ownership proof and are ignored.
If a child cannot be stopped, database cleanup is blocked. If release and
cleanup both fail, the original nonzero release exit status is retained and a
separate cleanup failure is reported; cleanup failure alone still blocks release.

Database cleanup requires a valid generated run-owned name and rechecks
isolation from the publication target before connecting. Transient timeouts,
connection failures, and PostgreSQL shutdown/lock/busy errors receive at most
two attempts using fresh clients against the **same recorded database**.
Permission failures are not retried, and explicit/unowned targets receive no
cleanup SQL. Each default attempt is bounded by a 5-second connection deadline,
two 10-second query deadlines, and a 2-second shutdown deadline. The outer
database-cleanup deadline defaults to 60 seconds to accommodate both attempts;
diagnostic commands retain their separate 10-second default. The existing
`RELEASE_CLEANUP_TIMEOUT_SECONDS` override applies to both if supplied.

Failed teardown retains its private database-state file, rather than discarding
the only cleanup target. After resolving the failure and confirming the owned
applications have stopped, retry with `node scripts/release-smoke-database.mjs
cleanup <retained-state-path>` in the same environment. Do not guess database
names, reuse another run's state, or point cleanup at an explicit target. Remove
the retained state file after successful recovery. No credential is stored in it.

The isolation guard defines the writable physical target as normalized host,
effective PostgreSQL port (default `5432`), and decoded database name. Usernames,
passwords, URL protocol spelling, query ordering, and schema/search-path
parameters cannot make one physical database appear distinct. Different host
spellings are ambiguous without provider-specific identity data, so the guard
fails closed; candidate smoke must use an explicit different database on the
same PostgreSQL endpoint.

The isolated setup executes the release-critical reviewed migrations in
rollback-only fixtures, then compares its read-only structural schema snapshot
with the publishing database before the candidate starts. A mismatch fails as
`target-drift` with the differing schema category; the release flow never
applies migrations or repairs the publishing target.

Ordinary browser validation intentionally sets
`RELEASE_PUBLICATION_SCHEMA_PREFLIGHT=0` because it creates its own disposable
candidate database and must remain usable while a development publishing
database is being migrated. The release build explicitly sets the preflight to
`1`; this opt-out is not used by release approval.

Currently published verification is separate and read-only. The workflow pairs
`PRODUCTION_BASE_URL` with the identical
`RELEASE_PUBLISHED_SMOKE_TARGET` and requires
`RELEASE_PUBLISHED_SMOKE_MODE=read-only` before the browser starts. It receives
no database URL or Clerk secret; the verifier fails closed if any publication,
smoke, or Clerk secret input is supplied. This published boundary therefore
creates no identities, performs no stale-fixture cleanup or schema preparation,
and proves only anonymous authorization, live Clerk proxy availability, and
Google provider visibility. Mutation-based identity coverage remains paired with
the isolated candidate target above, never with customer data behind the
published URL.

Before publishing a release that depends on the account-role migration:

1. Let the normal post-merge setup apply the schema to development.
2. Use the Publish flow to review and apply the development-to-production
   database diff. Do not run `drizzle-kit push`, custom production migration
   scripts, or startup-time DDL against production.
3. Verify the production schema read-only through the database pane or an
   approved production read-only query. Confirm `users.role` uses the
   `account_role` values `Admin` and `User`, and that the legacy tester/session
   objects are absent.
4. Stop and resolve any schema mismatch before enabling the release smoke.

Migration `0025_reconcile_legacy_tester_accounts.sql` is intentionally
fail-closed when a legacy account has the `Admin` role. No release check or
fixture cleanup authorizes deleting existing users, inventory, or historical
records.
