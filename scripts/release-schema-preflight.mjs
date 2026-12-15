import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

export const REQUIRED_AUTH_COLUMNS = new Set([
  "id",
  "clerk_identity_id",
  "email",
  "first_name",
  "last_name",
  "approved",
  "rejected",
  "role",
  "capabilities",
]);

const REQUIRED_ROLE_VALUES = new Set(["Admin", "User"]);
const REVIEWED_MIGRATION_NAMES = [
  "0023_remove_tester_auth_add_account_roles.sql",
  "0025_reconcile_legacy_tester_accounts.sql",
  "0026_add_users_clerk_user_id.sql",
  "0027_add_user_capabilities.sql",
];

// Metadata-only fingerprints of the reviewed public-schema transition. The
// legacy target was read without mutation; the candidate was exported into
// an owned disposable database and checked with the reviewed migrations.
// Re-review BOTH sides before updating these values.
// Review provenance and complete metadata delta:
// docs/validation/publish-column-expansion.md
// Additive shared catalog and durable photo-cleanup candidate proofs:
// docs/validation/shared-wire-catalogs-migration.md
// docs/validation/photo-storage-cleanup-retry-schema.md
// docs/validation/profile-image-cleanup-migration.md
export const REVIEWED_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "9b605fe3851fd0942a62a67403d963f16f2c67bcb76640f8b2bc70d4535c401f",
  candidateFingerprint: "475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f",
});

// Current production was read metadata-only on 2026-11-09. It is the prior
// typed-column schema, before shared catalogs and durable photo/profile cleanup.
// This remains an exact reviewed pair, not permission for arbitrary schemas.
// Provenance: docs/validation/catalog-publication-transition.md
export const REVIEWED_ADDITIVE_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "cfae49acdc69e95753285f0b88e2b3f1cf84824acc3066f4bee025fe2b10b660",
  candidateFingerprint: "475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f",
});

// The catalog-only candidate is also an exact supported source schema for
// this additive retry-table update, in case it has already reached production.
export const REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "d8c0d7604b22e417c47d973c81bb3ec4d409d3029422ce1c1155cc51ef9e8046",
  candidateFingerprint: "475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f",
});

// Preserve the exact candidate accepted on main before profile cleanup was
// added. The isolated migration contract proves this additive source shape.
export const REVIEWED_PROFILE_CLEANUP_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "5dc0315385d92aa1e9deff52429446323f37af4b82b6bcdd592fc16bfa2f08c0",
  candidateFingerprint: "475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f",
});

// Add only the durable PDF-job table to the exact prior candidate. Both shapes
// are reconstructed and compared in an owned disposable PostgreSQL database;
// this is not a claim about the currently deployed schema.
// Provenance: docs/validation/large-pdf-export-delivery.md
export const REVIEWED_PDF_JOB_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f",
  candidateFingerprint: "fe35208d9f888fec8283e0235b8efc13dc829fec78685a2778ea662114c0f329",
});

// Add the per-photo intentional-unassigned disposition to the exact PDF-job
// candidate. Both fingerprints are reconstructed by the isolated migration
// contract; older accepted sources compose only through exact approved pairs.
// Provenance: docs/validation/detail-photo-disposition-migration.md
export const REVIEWED_DETAIL_PHOTO_DISPOSITION_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "fe35208d9f888fec8283e0235b8efc13dc829fec78685a2778ea662114c0f329",
  candidateFingerprint: "f1d7c332e45d8287238f65c7265631a0f8ba8626fd504d48bbbc71de70d7c9ff",
});

// Exact additive guest schema, reconstructed by the isolated migration test.
// Provenance: docs/validation/guest-session-links-migration.md
export const REVIEWED_GUEST_SESSION_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "f1d7c332e45d8287238f65c7265631a0f8ba8626fd504d48bbbc71de70d7c9ff",
  candidateFingerprint: "3dca06e36a06d91bc3da02ca61c4f5ba53e15704e291125f06a28ca0439eac15",
});

// Preserve the reviewed pre-rebase sticker-only pair unchanged.
// Provenance: docs/validation/green-sticker-scan-delivery.md
export const REVIEWED_GREEN_STICKER_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "fe35208d9f888fec8283e0235b8efc13dc829fec78685a2778ea662114c0f329",
  candidateFingerprint: "870bdc63c4e5c4d254214f6e751d152afd05d2622a518186908bf9599634d9af",
});

// The rebase adds guests/detail-photo disposition to the sticker candidate.
// Both exact paths are reconstructed in the owned PostgreSQL migration test;
// none of the historical pairs above is changed or generalized.
export const REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "3dca06e36a06d91bc3da02ca61c4f5ba53e15704e291125f06a28ca0439eac15",
  candidateFingerprint: "2ddf9f7790abdaed252bb4195d77cfecb995c57698da8413f11e037deaa19385",
});
export const REVIEWED_STICKER_GUEST_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "870bdc63c4e5c4d254214f6e751d152afd05d2622a518186908bf9599634d9af",
  candidateFingerprint: "2ddf9f7790abdaed252bb4195d77cfecb995c57698da8413f11e037deaa19385",
});

// Add the durable server-side scanner apply jobs table to the exact prior
// combined sticker/guest candidate. Both shapes are reconstructed and verified
// in the owned PostgreSQL migration test; historical pairs stay unchanged and
// compose only through exact reviewed edges.
export const REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "2ddf9f7790abdaed252bb4195d77cfecb995c57698da8413f11e037deaa19385",
  candidateFingerprint: "0e42eb86168150d8de5dc37e2ee95ff037fd84cd9e314e8e0663a7c8ce60ca27",
});

// Add the singleton ai_model_settings table to the exact prior scanner apply
// jobs candidate. Both shapes are reconstructed and verified in the owned
// PostgreSQL migration test; historical pairs stay unchanged and compose only
// through exact reviewed edges.
export const REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "0e42eb86168150d8de5dc37e2ee95ff037fd84cd9e314e8e0663a7c8ce60ca27",
  candidateFingerprint: "656da0fea7591d67ab56c7d2304e8ee5c7f292c26f6a66d3f2fa3865fa5539fb",
});

// Add private session inventory metadata to the exact prior AI model settings
// candidate. Both shapes are reconstructed and verified in the owned PostgreSQL
// migration test; historical pairs stay unchanged and compose only through
// exact reviewed edges.
export const REVIEWED_SESSION_INVENTORY_FILES_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "656da0fea7591d67ab56c7d2304e8ee5c7f292c26f6a66d3f2fa3865fa5539fb",
  candidateFingerprint: "7c34518f2ae4673b1d53007f51bdda94d7eef55dcf4e0b663197f22d03cc5075",
});
export const REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "7c34518f2ae4673b1d53007f51bdda94d7eef55dcf4e0b663197f22d03cc5075",
  candidateFingerprint: "884053709fe21f870d1361dd3f0c948433f6f9b6f1ff114fa92b93bb9b6156a8",
});

// Add the nullable photo Undo relationship metadata column to the exact prior
// session inventory updater candidate. Both shapes are reconstructed and
// verified in the owned PostgreSQL migration test; historical pairs stay
// unchanged and compose only through exact reviewed edges.
export const REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "884053709fe21f870d1361dd3f0c948433f6f9b6f1ff114fa92b93bb9b6156a8",
  candidateFingerprint: "b2c8d756bed07beb9c284f37b283013ea3ff4aabd1769d57111f23ea02ae4044",
});

// Add the self-referencing parent-photo relationship to the exact reviewed
// photo Undo candidate. Both fingerprints are reconstructed by the isolated
// migration test; older accepted sources compose only through exact pairs.
export const REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "b2c8d756bed07beb9c284f37b283013ea3ff4aabd1769d57111f23ea02ae4044",
  candidateFingerprint: "589530cfbecf67de594e3d464f7cf0c8337e92527bf547292d9064a6c3023cf4",
});

// Add the opt-in auto_link_child_pins boolean preference (default false) to
// user_settings on top of the exact reviewed parent-pin candidate.
export const REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "589530cfbecf67de594e3d464f7cf0c8337e92527bf547292d9064a6c3023cf4",
  candidateFingerprint: "f67ae934a8e0cd224cb2014d75fa868b1132ecd128068bf4c38a4ffce51da0e1",
});

// Add the is_alternate_viewpoint boolean flag (default false) to photos on top
// of the exact reviewed auto-link child-pins candidate.
export const REVIEWED_ALTERNATE_VIEWPOINT_PUBLICATION_TRANSITION = Object.freeze({
  schemaName: "public",
  legacyFingerprint: "f67ae934a8e0cd224cb2014d75fa868b1132ecd128068bf4c38a4ffce51da0e1",
  candidateFingerprint: "a037255545cf5ac4130c7d607d1c75a0765a8b81065c6eedc44126515ec4a98d",
});

export class ReleaseSchemaPreflightError extends Error {
  constructor(classification, message, options = {}) {
    super(`${message} [classification: ${classification}]`, options);
    this.name = "ReleaseSchemaPreflightError";
    this.classification = classification;
  }
}

function databaseTarget(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    throw new Error("Release smoke database target must be a valid PostgreSQL URL");
  }

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("Release smoke database target must use the PostgreSQL protocol");
  }

  if (!url.hostname || !url.pathname || url.pathname === "/") {
    throw new Error(
      "Release smoke database target must include an explicit host and database name",
    );
  }
  if (url.hostname.includes(",")) {
    throw new Error(
      "Release smoke database target cannot use a multi-host connection value",
    );
  }
  const endpointOverride = [
    "host",
    "hostaddr",
    "port",
    "dbname",
    "database",
    "service",
    "servicefile",
  ].find((name) => url.searchParams.has(name));
  if (endpointOverride) {
    throw new Error(
      `Release smoke database target cannot prove effective identity when ${endpointOverride} is supplied as connection metadata`,
    );
  }

  let databaseName;
  try {
    databaseName = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error(
      "Release smoke database target contains an invalid encoded database name",
    );
  }
  if (!databaseName || databaseName.includes("/")) {
    throw new Error(
      "Release smoke database target must include exactly one database name",
    );
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const port = url.port || "5432";
  return {
    host,
    port,
    databaseName,
    identity: `${host}:${port}/${databaseName}`,
  };
}

export function assertIsolatedReleaseDatabase({
  releaseDatabaseUrl,
  publicationDatabaseUrl,
}) {
  if (!releaseDatabaseUrl) {
    throw new Error(
      "RELEASE_SMOKE_DATABASE_URL is required; refusing to run release smoke against an implicit database",
    );
  }
  if (!publicationDatabaseUrl) {
    throw new Error(
      "DATABASE_URL is required as the publishing target; refusing to verify an unscoped release database",
    );
  }

  const releaseTarget = databaseTarget(releaseDatabaseUrl);
  const publicationTarget = databaseTarget(publicationDatabaseUrl);
  if (
    releaseTarget.host !== publicationTarget.host ||
    releaseTarget.port !== publicationTarget.port
  ) {
    throw new Error(
      "Release smoke database endpoint aliases cannot be proven distinct safely; use explicit targets on the same PostgreSQL host and port with different database names",
    );
  }
  if (releaseTarget.databaseName === publicationTarget.databaseName) {
    throw new Error(
      "RELEASE_SMOKE_DATABASE_URL must be a dedicated target distinct from DATABASE_URL; refusing to mutate the publishing database",
    );
  }

  return releaseTarget.identity;
}

export async function readReviewedMigrations() {
  const migrations = Object.fromEntries(
    await Promise.all(
      REVIEWED_MIGRATION_NAMES.map(async (name) => [
        name,
        await readFile(resolve(root, "migrations", name), "utf8"),
      ]),
    ),
  );

  const migration23 = migrations["0023_remove_tester_auth_add_account_roles.sql"];
  const migration25 = migrations["0025_reconcile_legacy_tester_accounts.sql"];
  const migration26 = migrations["0026_add_users_clerk_user_id.sql"];
  const migration27 = migrations["0027_add_user_capabilities.sql"];

  if (
    !/CREATE TYPE account_role/.test(migration23) ||
    !/ADD COLUMN IF NOT EXISTS role account_role/.test(migration23)
  ) {
    throw new Error(
      "Reviewed auth migration 0023 is missing the account role schema changes",
    );
  }
  if (
    !/DROP TABLE IF EXISTS sessions/.test(migration25) ||
    !/requires exactly one retained Admin/.test(migration25) ||
    !/DELETE FROM counting_sessions/.test(migration25)
  ) {
    throw new Error(
      "Reviewed auth migration 0025 is missing its safe legacy-account reconciliation guard",
    );
  }
  if (
    !/ADD COLUMN IF NOT EXISTS "clerk_user_id"/.test(migration26) ||
    !/CREATE UNIQUE INDEX IF NOT EXISTS "users_clerk_user_id_unique"/.test(migration26)
  ) {
    throw new Error(
      "Reviewed auth migration 0026 is missing the durable Clerk identity mapping",
    );
  }
  if (
    !/ADD COLUMN IF NOT EXISTS "capabilities" jsonb/.test(migration27) ||
    !/users_capabilities_object_check/.test(migration27)
  ) {
    throw new Error(
      "Reviewed auth migration 0027 is missing persisted User capabilities",
    );
  }

  return migrations;
}

async function verifyReviewedMigrations() {
  try {
    return await readReviewedMigrations();
  } catch (error) {
    if (error instanceof ReleaseSchemaPreflightError) throw error;
    throw new ReleaseSchemaPreflightError(
      "invalid-migration",
      error instanceof Error ? error.message : "reviewed migration content could not be read",
      { cause: error },
    );
  }
}

export async function readReleaseSchema(client) {
  const [
    identity,
    columns,
    roleValues,
    legacyColumns,
    legacySessions,
    schemaColumns,
    indexes,
  ] =
    await Promise.all([
      client.query(
        "SELECT current_database() AS database_name, current_schema() AS schema_name",
      ),
      client.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = 'users'`,
      ),
      client.query(
        `SELECT e.enumlabel
         FROM pg_type AS t
         JOIN pg_enum AS e ON e.enumtypid = t.oid
         JOIN pg_namespace AS n ON n.oid = t.typnamespace
         WHERE n.nspname = current_schema()
           AND t.typname = 'account_role'
         ORDER BY e.enumsortorder`,
      ),
      client.query(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND (
             (table_name = 'users' AND column_name = 'is_tester')
             OR (table_name = 'user_settings' AND column_name = 'tester_password')
           )`,
      ),
      client.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = current_schema()
           AND table_name = 'sessions'`,
      ),
      client.query(
        `SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = current_schema()
         ORDER BY table_name, ordinal_position`,
      ),
      client.query(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = current_schema()
         ORDER BY indexname`,
      ),
    ]);

  const actualColumns = new Set(
    columns.rows.map(({ column_name }) => column_name),
  );
  const missingColumns = [...REQUIRED_AUTH_COLUMNS].filter(
    (column) => !actualColumns.has(column),
  );
  const actualRoleValues = new Set(roleValues.rows.map(({ enumlabel }) => enumlabel));
  const missingRoleValues = [...REQUIRED_ROLE_VALUES].filter(
    (value) => !actualRoleValues.has(value),
  );
  const legacyObjects = [
    ...legacyColumns.rows.map(
      ({ table_name, column_name }) => `${table_name}.${column_name}`,
    ),
    ...legacySessions.rows.map(({ table_name }) => table_name),
  ];

  return {
    databaseName: identity.rows[0]?.database_name,
    schemaName: identity.rows[0]?.schema_name,
    missingColumns,
    missingRoleValues,
    legacyObjects,
    schemaState: {
      columns: schemaColumns.rows.map(
        ({
          table_name,
          column_name,
          data_type,
          udt_name,
          is_nullable,
          column_default,
        }) => ({
          table_name,
          column_name,
          data_type,
          udt_name,
          is_nullable,
          column_default,
        }),
      ),
      indexes: indexes.rows.map(({ indexname, indexdef }) => ({
        indexname,
        indexdef,
      })),
    },
    roleValues: [...actualRoleValues].sort(),
  };
}

function canonicalReleaseShape(schema) {
  if (
    !Array.isArray(schema?.schemaState?.columns) ||
    !Array.isArray(schema?.schemaState?.indexes) ||
    !Array.isArray(schema?.roleValues) ||
    !Array.isArray(schema?.legacyObjects)
  ) {
    throw new ReleaseSchemaPreflightError(
      "target-drift",
      "Cannot fingerprint incomplete publication schema metadata",
    );
  }
  const shape = {
    // A Publish migration appends columns; a fresh export may place them
    // elsewhere. Column position is not part of the schema contract.
    columns: [...schema.schemaState.columns].sort(
      (a, b) => a.table_name.localeCompare(b.table_name) ||
        a.column_name.localeCompare(b.column_name),
    ),
    indexes: [...schema.schemaState.indexes].sort(
      (a, b) => a.indexname.localeCompare(b.indexname),
    ),
    roleValues: [...schema.roleValues].sort(),
    legacyObjects: [...schema.legacyObjects].sort(),
  };
  return shape;
}

export function releaseSchemaFingerprint(schema) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalReleaseShape(schema)))
    .digest("hex");
}

function schemaDifferences(expected, actual) {
  const differences = [];
  const expectedShape = canonicalReleaseShape(expected);
  const actualShape = canonicalReleaseShape(actual);
  if (
    JSON.stringify([expectedShape.columns, expectedShape.indexes]) !==
    JSON.stringify([actualShape.columns, actualShape.indexes])
  ) {
    differences.push("columns or indexes differ from the reviewed schema");
  }
  if (JSON.stringify(expectedShape.roleValues) !== JSON.stringify(actualShape.roleValues)) {
    differences.push(
      `account_role values differ (expected ${[...REQUIRED_ROLE_VALUES].join(", ")})`,
    );
  }
  if (JSON.stringify(expectedShape.legacyObjects) !== JSON.stringify(actualShape.legacyObjects)) {
    differences.push("legacy auth objects differ");
  }
  return differences;
}

export function compareReleaseSchema(expected, actual) {
  return schemaDifferences(expected, actual);
}

export async function assertPublicationSchema(
  client,
  { expectedSchema, transition } = {},
) {
  // An explicit override remains a single pair (used by isolated contracts).
  const transitions = transition === undefined
    ? [
        REVIEWED_PUBLICATION_TRANSITION,
        REVIEWED_ADDITIVE_PUBLICATION_TRANSITION,
        REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION,
        REVIEWED_PROFILE_CLEANUP_PUBLICATION_TRANSITION,
        REVIEWED_PDF_JOB_PUBLICATION_TRANSITION,
        REVIEWED_DETAIL_PHOTO_DISPOSITION_PUBLICATION_TRANSITION,
        REVIEWED_GUEST_SESSION_PUBLICATION_TRANSITION,
        REVIEWED_GREEN_STICKER_PUBLICATION_TRANSITION,
        REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION,
        REVIEWED_STICKER_GUEST_PUBLICATION_TRANSITION,
        REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION,
        REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION,
        REVIEWED_SESSION_INVENTORY_FILES_PUBLICATION_TRANSITION,
        REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION,
        REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION,
        REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION,
        REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION,
        REVIEWED_ALTERNATE_VIEWPOINT_PUBLICATION_TRANSITION,
      ]
    : [transition];
  if (
    !expectedSchema || transitions.some((pair) =>
      !pair || pair.schemaName !== "public" ||
      !/^[a-f0-9]{64}$/.test(pair.legacyFingerprint ?? "") ||
      !/^[a-f0-9]{64}$/.test(pair.candidateFingerprint ?? ""))
  ) {
    throw new ReleaseSchemaPreflightError(
      "target-drift",
      "Publication schema transition metadata is missing or invalid",
    );
  }
  await verifyReviewedMigrations();
  const actual = await readReleaseSchema(client);
  if (
    expectedSchema.schemaName !== "public" ||
    actual.schemaName !== "public" ||
    !expectedSchema.databaseName ||
    !actual.databaseName
  ) {
    throw new ReleaseSchemaPreflightError(
      "target-drift",
      "Publication schema identity differs from the reviewed public schema",
    );
  }
  const differences = compareReleaseSchema(expectedSchema, actual);
  if (differences.length === 0) {
    if (actual.missingColumns.length || actual.missingRoleValues.length || actual.legacyObjects.length) {
      throw new ReleaseSchemaPreflightError(
        "target-drift",
        "Publishing database is missing required auth schema or retains legacy auth objects",
      );
    }
    return { mode: "current", schema: actual };
  }
  for (const pair of transitions) {
    if (
      releaseSchemaFingerprint(expectedSchema) === pair.candidateFingerprint &&
      releaseSchemaFingerprint(actual) === pair.legacyFingerprint
    ) {
      return {
        mode: pair === REVIEWED_ADDITIVE_PUBLICATION_TRANSITION ||
          pair === REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION ||
          pair === REVIEWED_PROFILE_CLEANUP_PUBLICATION_TRANSITION
          || pair === REVIEWED_PDF_JOB_PUBLICATION_TRANSITION
          || pair === REVIEWED_DETAIL_PHOTO_DISPOSITION_PUBLICATION_TRANSITION
          || pair === REVIEWED_GUEST_SESSION_PUBLICATION_TRANSITION
          || pair === REVIEWED_GREEN_STICKER_PUBLICATION_TRANSITION
          || pair === REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION
          || pair === REVIEWED_STICKER_GUEST_PUBLICATION_TRANSITION
          || pair === REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION
          || pair === REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION
          || pair === REVIEWED_SESSION_INVENTORY_FILES_PUBLICATION_TRANSITION
          || pair === REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION
          || pair === REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION
          || pair === REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION
          || pair === REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION
          || pair === REVIEWED_ALTERNATE_VIEWPOINT_PUBLICATION_TRANSITION
          ? "reviewed-additive" : "reviewed-legacy",
        schema: actual,
      };
    }
  }
  // Compose only paths made from exact, immutable reviewed pairs. Every
  // intermediate schema is an explicit candidate/legacy fingerprint; no
  // inferred differences or caller-supplied override gain new authority.
  const actualFingerprint = releaseSchemaFingerprint(actual);
  const expectedFingerprint = releaseSchemaFingerprint(expectedSchema);
  const reviewedCandidatesByLegacy = new Map();
  for (const pair of transitions) {
    const candidates = reviewedCandidatesByLegacy.get(pair.legacyFingerprint) ?? new Set();
    candidates.add(pair.candidateFingerprint);
    reviewedCandidatesByLegacy.set(pair.legacyFingerprint, candidates);
  }
  const pendingFingerprints = [actualFingerprint];
  const visitedFingerprints = new Set();
  while (transition === undefined && pendingFingerprints.length > 0) {
    const fingerprint = pendingFingerprints.pop();
    if (fingerprint === expectedFingerprint) {
      return { mode: "reviewed-additive", schema: actual };
    }
    if (visitedFingerprints.has(fingerprint)) continue;
    visitedFingerprints.add(fingerprint);
    pendingFingerprints.push(...(reviewedCandidatesByLegacy.get(fingerprint) ?? []));
  }
  throw new ReleaseSchemaPreflightError(
    "target-drift",
    `publishing schema differs from the reviewed isolated schema and the approved exact transitions ` +
      `(candidate=${releaseSchemaFingerprint(expectedSchema)}, publishing=${releaseSchemaFingerprint(actual)}; ` +
      `${differences.join("; ")})`,
  );
}

function migrationBody(sql) {
  return sql
    .replace(/^\s*BEGIN;\s*/i, "")
    .replace(/\s*COMMIT;\s*$/i, "");
}

async function executeInRollback(client, sql, setupSql = []) {
  await client.query("BEGIN");
  try {
    for (const statement of setupSql) await client.query(statement);
    await client.query(migrationBody(sql));
  } finally {
    await client.query("ROLLBACK");
  }
}

export async function executeReviewedMigrations(client) {
  const migrations = await verifyReviewedMigrations();
  try {
    await executeInRollback(
      client,
      migrations["0023_remove_tester_auth_add_account_roles.sql"],
      [
        'ALTER TABLE "users" DROP COLUMN IF EXISTS "role"',
        'DROP TYPE IF EXISTS "account_role"',
        'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_tester" boolean DEFAULT false NOT NULL',
        'ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "tester_password" text',
      ],
    );
    await executeInRollback(
      client,
      migrations["0026_add_users_clerk_user_id.sql"],
      ['ALTER TABLE "users" DROP COLUMN IF EXISTS "clerk_user_id"'],
    );
    await executeInRollback(
      client,
      migrations["0027_add_user_capabilities.sql"],
      [
        'ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_capabilities_object_check"',
        'ALTER TABLE "users" DROP COLUMN IF EXISTS "capabilities"',
      ],
    );

    const adminId = `release-schema-admin-${process.pid}`;
    const userId = `release-schema-user-${process.pid}`;
    await executeInRollback(
      client,
      migrations["0025_reconcile_legacy_tester_accounts.sql"],
      [
        `INSERT INTO "users" ("id", "email", "approved", "rejected", "role") VALUES ('${adminId}', '${adminId}@invalid.test', true, false, 'Admin'), ('${userId}', '${userId}@invalid.test', true, false, 'User')`,
      ],
    );
  } catch (error) {
    if (error instanceof ReleaseSchemaPreflightError) throw error;
    throw new ReleaseSchemaPreflightError(
      "execution-failure",
      `reviewed migration execution failed: ${error instanceof Error ? error.message : "unknown PostgreSQL error"}`,
      { cause: error },
    );
  }
}

export async function assertReleaseSchema(client, { expectedSchema, target = "release" } = {}) {
  await verifyReviewedMigrations();
  const schema = await readReleaseSchema(client);
  if (schema.missingColumns.length > 0 || schema.missingRoleValues.length > 0) {
    const missing = [
      ...schema.missingColumns.map((column) => `users.${column}`),
      ...schema.missingRoleValues.map((value) => `account_role=${value}`),
    ];
    throw new ReleaseSchemaPreflightError(
      target === "publishing" ? "target-drift" : "execution-failure",
      `Release schema preflight failed before fixture provisioning: missing ${missing.join(", ")} in ${schema.databaseName}.${schema.schemaName}`,
    );
  }
  if (schema.legacyObjects.length > 0) {
    throw new ReleaseSchemaPreflightError(
      target === "publishing" ? "target-drift" : "execution-failure",
      `Release schema preflight failed before fixture provisioning: legacy auth objects remain (${schema.legacyObjects.join(", ")})`,
    );
  }
  if (expectedSchema) {
    const differences = compareReleaseSchema(expectedSchema, schema);
    if (differences.length > 0) {
      throw new ReleaseSchemaPreflightError(
        "target-drift",
        `publishing schema differs from the reviewed isolated schema (${differences.join("; ")})`,
      );
    }
  }
  return schema;
}