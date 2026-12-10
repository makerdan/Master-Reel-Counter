# Session inventory updater schema transition

The session inventory metadata table and updater identity are separate additive
schema transitions. The release preflight keeps both exact edges so an earlier
accepted schema can reach the current candidate without accepting unreviewed
schema drift:

- AI model settings candidate → session inventory metadata table:
  `656da0fea7591d67ab56c7d2304e8ee5c7f292c26f6a66d3f2fa3865fa5539fb` →
  `7c34518f2ae4673b1d53007f51bdda94d7eef55dcf4e0b663197f22d03cc5075`.
- Session inventory metadata table → updater attribution:
  `7c34518f2ae4673b1d53007f51bdda94d7eef55dcf4e0b663197f22d03cc5075` →
  `884053709fe21f870d1361dd3f0c948433f6f9b6f1ff114fa92b93bb9b6156a8`.

The release-schema contract test executes both migrations in an isolated
PostgreSQL database, verifies their exact fingerprints and additive metadata,
checks both migrations are safe to reapply, and rejects a modified updater
column shape. Fingerprints come from the release preflight's canonicalizer.
