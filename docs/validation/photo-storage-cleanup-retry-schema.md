# Durable photo cleanup retry schema

## Schema change

Migration `0033_add_storage_cleanup_retries.sql` adds the
`storage_cleanup_retries` table. Its canonical object path is the idempotency
key; retry attempts use bounded backoff, and successful or already-missing
objects remove their retry record. The existing scheduled cleanup cycle checks
all current photo, profile-avatar, company-logo, and pending-upload references
before deleting an object.

## Release schema coverage

The release schema contract creates a disposable PostgreSQL database from the
current Drizzle schema, removes both additive tables inside a rollback-only
transaction to reproduce the previously reviewed typed-column schema, then
executes migrations 0032 and 0033 and asserts the complete candidate schema is
restored. No production database was queried or changed for this addition.

The updated candidate fingerprint is
`5dc0315385d92aa1e9deff52429446323f37af4b82b6bcdd592fc16bfa2f08c0`. The
pre-existing catalog-only candidate is also retained as an exact source
fingerprint for this additive table change. Arbitrary schema differences are
still rejected.
