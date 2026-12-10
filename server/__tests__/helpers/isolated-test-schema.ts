import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { pool } from "../../db";

type ConfigurablePoolOptions = {
  max?: number;
  options?: string;
};

export interface IsolatedTestSchema {
  schema: string;
  dispose: () => Promise<void>;
}

export interface IsolatedTestSchemaOptions {
  prefix?: string;
  targetPool?: pg.Pool;
}

let cachedMigrationSchemaSql: string | null = null;

function exportMigrationSchemaSql(): string {
  if (cachedMigrationSchemaSql === null) {
    cachedMigrationSchemaSql = execFileSync(
      "npx",
      [
        "drizzle-kit",
        "export",
        "--sql",
        "--dialect",
        "postgresql",
        "--schema",
        "./shared/migration-schema.ts",
      ],
      { encoding: "utf8" },
    );
  }
  return cachedMigrationSchemaSql;
}

function buildSchemaName(prefix: string): string {
  const sanitized = prefix
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]/g, "_")
    .replaceAll(/_+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  const normalized = sanitized
    ? (/^[a-z]/.test(sanitized) ? sanitized : `s_${sanitized}`).slice(0, 20)
    : "isolated_test";
  const token = randomUUID().replaceAll("-", "").slice(0, 16);
  return `${normalized}_${process.pid}_${token}`;
}

export async function setPoolSearchPath(
  targetPool: pg.Pool,
  searchPath: string,
): Promise<void> {
  const poolOptions = (targetPool as unknown as {
    options: ConfigurablePoolOptions;
  }).options;
  const clientCount = poolOptions.max ?? 10;
  const clients: pg.PoolClient[] = [];
  try {
    await Promise.all(
      Array.from({ length: clientCount }, async () => {
        const client = await targetPool.connect();
        clients.push(client);
      }),
    );
    await Promise.all(
      clients.map((client) =>
        client.query("SELECT set_config('search_path', $1, false)", [searchPath]),
      ),
    );
  } finally {
    for (const client of clients) client.release();
  }
}

export async function createIsolatedTestSchema(
  options: IsolatedTestSchemaOptions = {},
): Promise<IsolatedTestSchema> {
  const targetPool = options.targetPool ?? pool;
  const targetPoolOptions = (targetPool as unknown as {
    options: ConfigurablePoolOptions;
  }).options;
  const schema = buildSchemaName(options.prefix ?? "isolated_test");
  const schemaSql = exportMigrationSchemaSql().replaceAll(
    '"public".',
    `"${schema}".`,
  );

  const setupPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const setupClient = await setupPool.connect();
  let schemaCreated = false;
  try {
    await setupClient.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await setupClient.query(`SET search_path TO "${schema}"`);
    await setupClient.query(schemaSql);
  } catch (error) {
    if (schemaCreated) {
      await setupClient
        .query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
        .catch(() => {});
    }
    setupClient.release();
    await setupPool.end();
    throw error;
  }
  setupClient.release();

  let previousSearchPath: string;
  const previousPoolOptions = targetPoolOptions.options;
  try {
    previousSearchPath = (
      await targetPool.query("SHOW search_path")
    ).rows[0].search_path as string;
    targetPoolOptions.options = [
      previousPoolOptions,
      `-c search_path=${schema}`,
    ]
      .filter(Boolean)
      .join(" ");
    await setPoolSearchPath(targetPool, schema);
  } catch (error) {
    targetPoolOptions.options = previousPoolOptions;
    await setupPool
      .query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      .catch(() => {});
    await setupPool.end();
    throw error;
  }

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    targetPoolOptions.options = previousPoolOptions;
    try {
      await setPoolSearchPath(targetPool, previousSearchPath);
    } finally {
      try {
        await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await setupPool.end();
      }
    }
  };

  return { schema, dispose };
}

export async function withIsolatedTestSchema<T>(
  prefix: string,
  callback: (context: IsolatedTestSchema) => Promise<T>,
  targetPool?: pg.Pool,
): Promise<T> {
  const isolated = await createIsolatedTestSchema({ prefix, targetPool });
  try {
    return await callback(isolated);
  } finally {
    await isolated.dispose();
  }
}
