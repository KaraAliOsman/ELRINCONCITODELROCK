// Writes the D1 database_id of "rinconcito-db" into wrangler.jsonc.
// Usage: node scripts/set-d1-database-id.mjs <uuid>
import fs from "node:fs/promises";

const id = process.argv[2] || "";
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
  throw new Error("A valid D1 database UUID is required.");

const file = "wrangler.jsonc";
const source = await fs.readFile(file, "utf8");
const nameLine = /^([ \t]*)"database_name": "rinconcito-db",\r?\n/m;
const match = source.match(nameLine);
if (!match)
  throw new Error('Could not find "rinconcito-db" in wrangler.jsonc.');

// Drop any previous database_id, then add the new one right after the name.
const withoutId = source.replace(/^[ \t]*"database_id": "[^"]*",\r?\n/m, "");
const updated = withoutId.replace(
  nameLine,
  (line, indent) => `${line}${indent}"database_id": "${id}",\n`,
);
await fs.writeFile(file, updated);
console.log(`wrangler.jsonc now uses D1 database ${id}.`);
