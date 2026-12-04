import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

export function resolveAdminDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env["POSTGRES_ADMIN_URL"];
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim();
  }
  const user = env["POSTGRES_USER"] || "postgres";
  const password = env["POSTGRES_PASSWORD"] || "chosen_postgres_dev";
  const host = env["POSTGRES_HOST"] || "127.0.0.1";
  const port = env["POSTGRES_PORT"] || "5433";
  const db = env["POSTGRES_DB"] || "chosen";
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(db)}`;
}

export async function initDatabase(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const initdbDir = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../docker/initdb",
  );
  const files = (await readdir(initdbDir))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No .sql files found in ${initdbDir}`);
  }

  const client = new Client({ connectionString: resolveAdminDatabaseUrl(env) });
  await client.connect();
  try {
    await client.query(
      "DROP SCHEMA IF EXISTS app_state, langgraph, semantic, public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO PUBLIC;",
    );
    for (const file of files) {
      const sql = await readFile(join(initdbDir, file), "utf8");
      await client.query(sql);
    }
    return files;
  } finally {
    await client.end();
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const applied = await initDatabase();
  console.log(
    `[db:init] initialized database from docker/initdb (${applied.join(", ")}).`,
  );
}
