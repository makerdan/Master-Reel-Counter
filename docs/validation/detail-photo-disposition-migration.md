# Detail-photo disposition schema transition

Migration `0035_intentional_detail_photo_unassigned.sql` adds the
`photos.intentional_unassigned` boolean with a false default. The schema
contract executes it in an owned disposable PostgreSQL database, compares the
result using the application's `readReleaseSchema` and
`releaseSchemaFingerprint`, and verifies that the prior PDF-job candidate is
reconstructed exactly before applying this migration.

The approved exact transition is:

- Prior PDF-job candidate: `fe35208d9f888fec8283e0235b8efc13dc829fec78685a2778ea662114c0f329`
- Candidate with detail-photo disposition: `f1d7c332e45d8287238f65c7265631a0f8ba8626fd504d48bbbc71de70d7c9ff`

Publication preflight accepts this pair directly. Earlier supported schema
shapes are accepted only when every step in the path matches another explicit,
reviewed fingerprint pair. The migration contract also rejects changed schema
metadata and verifies that the migration reconstructs the candidate exactly.
These are isolated compatibility checks, not a query of production schema.
