# Guest session schema

The additive migration `0036_session_guest_credentials.sql` retains account
authentication, sessions, collaborators, inventory and the existing upload-intent
protocol. It adds separate guest principals (hashed opaque browser credentials,
display-name attribution, invitation/session binding and bounded expiration)
and nullable guest-specific upload-intent bindings. Account intents remain valid.
No existing objects or inventory are removed.

The isolated PostgreSQL release-schema contract reconstructs the prior schema,
applies this migration, and compares it with the ORM-exported candidate. Its
canonical fingerprints, not manually sorted metadata, are:

- Prior: `f1d7c332e45d8287238f65c7265631a0f8ba8626fd504d48bbbc71de70d7c9ff`
- Candidate: `3dca06e36a06d91bc3da02ca61c4f5ba53e15704e291125f06a28ca0439eac15`

Only this exact pair extends the existing publication transition chain.
Candidate drift (including credential-column nullability) is rejected.
Migration application belongs to the existing reviewed release process; this
task does not deploy or migrate production.

Expired credentials lose authority immediately on every check. Existing bounded
orphan maintenance nulls at most 100 expired credential hashes per pass while
retaining guest IDs/display names for historical attribution. Guest upload
reservations expire no later than their credential or 15 minutes; existing
orphan-intent cleanup reclaims unregistered objects without removing registered
photos. Guest uploads reserve the existing 50 MiB per-request maximum before
accepting bytes, then account actual validated bytes against a 512 MiB session
and 10 GiB session-owner aggregate guest-admission ceiling, including existing
photos and outstanding reservations. Owner-wide PostgreSQL advisory locking
coordinates reservations across sessions and instances. Display-name changes
cannot reset these budgets.

If a guest storage write starts but enrollment expires/revokes or the connection
fails, its upload intent remains charged and discoverable until existing orphan
maintenance confirms deletion. Parser/content rejections before a storage write
release their unused reservation. A response-close callback must never erase
ownership of a possibly started write.
