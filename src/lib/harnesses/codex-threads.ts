import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configDir, readJson } from "../config/settings.js";
import { readConfigFile, replaceFile } from "../config/native-config-store.js";
import {
  databaseCommand,
  literal,
  sqliteBinary,
} from "../config/sqlite-store.js";
import { CnError } from "../errors.js";
import { isRecord, record } from "../validation.js";
import type { Environment } from "../types.js";
import { filesIn, parseLine } from "./recall.js";

// Codex refuses to resume a thread under another provider, so a conversation
// started in plain Codex is moved to Concentrate first, with a backup to undo it.
const PROVIDER = "concentrate";
const COMPACTION_NOTE =
  "Earlier context in this conversation was compacted into an encrypted summary that this provider cannot read. Rely on the messages that follow, and ask the user if anything from earlier is needed.";

const backups = (env: Environment) =>
  path.join(configDir(env), "codex-thread-backups");

// Codex keeps its thread index in the newest state_<n>.sqlite.
function stateDatabase(env: Environment) {
  const home =
    env.CODEX_SQLITE_HOME ||
    env.CODEX_HOME ||
    path.join(env.HOME || os.homedir(), ".codex");
  const versions = filesIn(home, ".sqlite")
    .map((file) =>
      Number(/^state_(\d+)\.sqlite$/.exec(path.basename(file))?.[1]),
    )
    .filter((version) => Number.isInteger(version));
  return versions.length
    ? path.join(home, `state_${Math.max(...versions)}.sqlite`)
    : null;
}

// Another provider can't read OpenAI-encrypted reasoning or compacted history.
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!isRecord(value)) return value;
  if (value.type === "compaction")
    return {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: COMPACTION_NOTE }],
    };
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) => !(value.type === "reasoning" && key === "encrypted_content"),
      )
      .map(([key, entry]) => [key, scrub(entry)]),
  );
}

// Unchanged lines stay byte for byte as Codex wrote them.
function scrubLine(line: string) {
  const entry = parseLine(line);
  if (!entry) return line;
  const scrubbed = JSON.stringify(scrub(entry));
  return scrubbed === JSON.stringify(entry) ? line : scrubbed;
}

// The first line is the thread's session_meta. Refuse one that would not
// survive a JSON round trip unchanged apart from the provider.
function withProvider(line: string, provider: string) {
  const entry = parseLine(line);
  if (entry?.type !== "session_meta" || !isRecord(entry.payload)) return null;
  if (JSON.stringify(entry) !== line) return null;
  return JSON.stringify({
    ...entry,
    payload: { ...entry.payload, model_provider: provider },
  });
}

// sqlite3 -json prints nothing for no rows.
function firstRow(output: string) {
  const rows: unknown = JSON.parse(output || "[]");
  return record(Array.isArray(rows) ? rows[0] : null);
}

function setProvider(
  database: string,
  id: string,
  from: string,
  to: string,
  env: Environment,
) {
  const output = databaseCommand(
    database,
    `BEGIN IMMEDIATE;\nUPDATE threads SET model_provider=${literal(to)} WHERE id=${literal(id)} AND model_provider=${literal(from)};\nSELECT changes() AS changed;\nCOMMIT;`,
    env,
    true,
    "Codex",
  );
  return firstRow(output).changed === 1;
}

/** Moves a thread started with another provider to Concentrate before `cn codex resume`. */
export function adoptCodexThread(id: string, env: Environment) {
  const database = stateDatabase(env);
  // Without the index or sqlite3, Codex reports any provider mismatch itself.
  if (!database || !sqliteBinary(env)) return;
  const row = firstRow(
    databaseCommand(
      database,
      `SELECT model_provider, rollout_path FROM threads WHERE id=${literal(id)};`,
      env,
      false,
      "Codex",
    ),
  );
  const { model_provider: provider, rollout_path: rollout } = row;
  if (
    typeof provider !== "string" ||
    provider === PROVIDER ||
    typeof rollout !== "string"
  )
    return;
  const text = rollout.endsWith(".jsonl") ? readConfigFile(rollout) : null;
  const [head, ...rest] = text?.split("\n") ?? [];
  const relabeled = head === undefined ? null : withProvider(head, PROVIDER);
  if (text == null || relabeled === null)
    throw new CnError(
      `cn can't move this conversation from ${provider} to Concentrate: its history file is missing or in an unexpected format. Continue it with plain codex.`,
    );
  replaceFile(path.join(backups(env), `${id}.jsonl`), text);
  replaceFile(
    path.join(backups(env), `${id}.json`),
    JSON.stringify({ id, provider, database, rollout }),
  );
  replaceFile(
    rollout,
    [relabeled, ...rest.map(scrubLine)].join("\n"),
    fs.statSync(rollout).mode & 0o777,
  );
  if (!setProvider(database, id, provider, PROVIDER, env))
    throw new CnError(
      "Codex changed this conversation while cn was moving it. Run the command again.",
    );
  console.error(
    `cn: moved this conversation from ${provider} to Concentrate (encrypted reasoning removed). cn reset codex moves it back.`,
  );
}

/** Moves every adopted thread back to its original provider. Returns how many. */
export function restoreCodexThreads(env: Environment) {
  const saved = filesIn(backups(env), ".json");
  for (const file of saved) {
    const { id, provider, database, rollout } = readJson(file);
    if (
      typeof id !== "string" ||
      typeof provider !== "string" ||
      typeof database !== "string" ||
      typeof rollout !== "string"
    )
      throw new CnError(`Unreadable Codex conversation backup: ${file}`);
    const original = fs
      .readFileSync(file.replace(/\.json$/, ".jsonl"), "utf8")
      .split("\n");
    const current = readConfigFile(rollout);
    if (current !== null) {
      const [head, ...rest] = current.split("\n");
      // Lines cn scrubbed get their original back; lines added on Concentrate
      // are scrubbed, because the original provider can't read their reasoning.
      const lines = rest.map((line, index) =>
        original[index + 1] !== undefined &&
        scrubLine(original[index + 1]) === line
          ? original[index + 1]
          : scrubLine(line),
      );
      replaceFile(
        rollout,
        [withProvider(head, provider) ?? head, ...lines].join("\n"),
        fs.statSync(rollout).mode & 0o777,
      );
    }
    if (fs.existsSync(database))
      setProvider(database, id, PROVIDER, provider, env);
    fs.rmSync(file.replace(/\.json$/, ".jsonl"), { force: true });
    fs.rmSync(file);
  }
  return saved.length;
}
