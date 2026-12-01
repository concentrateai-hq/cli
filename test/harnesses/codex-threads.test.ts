import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, expect } from "vitest";
import { fakeTool, runCn, setup } from "../helpers.js";

const ID = "01a22e44-aab9-7580-8a1a-2e46bd7ccb02";
const line = (value) => JSON.stringify(value);
const meta = (cwd, provider) =>
  line({
    timestamp: "2026-11-30T21:03:02.448Z",
    ordinal: 0,
    type: "session_meta",
    payload: { id: ID, cwd, source: "cli", model_provider: provider },
  });
const reasoning = (ordinal, secret) =>
  line({
    ordinal,
    type: "response_item",
    payload: {
      type: "reasoning",
      id: `rs_${ordinal}`,
      summary: [],
      encrypted_content: secret,
    },
  });
// Shapes from a Codex 0.172 rollout: a reasoning item and a compaction (also
// nested in the compacted line's replacement history). Floats keep Codex's format.
const body = [
  line({ ordinal: 1, type: "event_msg", payload: { type: "task_started" } }),
  reasoning(2, "openai-secret"),
  '{"ordinal":3,"type":"turn_context","payload":{"temperature":1.0}}',
  line({
    ordinal: 4,
    type: "compacted",
    payload: {
      message: "",
      replacement_history: [
        { type: "compaction", encrypted_content: "openai-summary" },
      ],
    },
  }),
];

function sql(database, statement) {
  const out = spawnSync("/usr/bin/sqlite3", [database], {
    input: statement,
    encoding: "utf8",
  });
  expect(out.status, out.stderr).toBe(0);
  return out.stdout.trim();
}

function thread(provider = "openai") {
  const { bin, config, env } = setup();
  const cwd = fs.realpathSync(env.HOME);
  const rollout = path.join(
    env.CODEX_HOME,
    "sessions",
    "2026",
    "12",
    "01",
    `rollout-${ID}.jsonl`,
  );
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  const original = [meta(cwd, provider), ...body, ""].join("\n");
  fs.writeFileSync(rollout, original);
  const database = path.join(env.CODEX_HOME, "state_5.sqlite");
  sql(
    database,
    `CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, model_provider TEXT);
     INSERT INTO threads VALUES('${ID}', '${rollout}', '${provider}');`,
  );
  const record = fakeTool(bin, "codex");
  return { env, config, cwd, rollout, original, database, record };
}

const provider = ({ database }) =>
  sql(database, "SELECT model_provider FROM threads;");
const lines = ({ rollout }) =>
  fs
    .readFileSync(rollout, "utf8")
    .split("\n")
    .map((l) => JSON.parse(l || "null"));

test("resuming a plain Codex thread moves it to Concentrate without encrypted history", () => {
  const t = thread();
  const result = runCn(["codex", "resume", ID], { env: t.env, cwd: t.cwd });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain(
    "moved this conversation from openai to Concentrate",
  );
  expect(t.record().args.slice(-2)).toStrictEqual(["resume", ID]);
  expect(provider(t)).toBe("concentrate");
  const text = fs.readFileSync(t.rollout, "utf8").split("\n");
  expect(text[1]).toBe(body[0]);
  expect(text[3]).toBe(body[2]);
  expect(lines(t)).toMatchObject([
    {
      type: "session_meta",
      payload: { id: ID, model_provider: "concentrate" },
    },
    { ordinal: 1 },
    { payload: { type: "reasoning", id: "rs_2" } },
    { ordinal: 3 },
    {
      type: "compacted",
      payload: {
        replacement_history: [
          { type: "message", role: "user", content: [{ type: "input_text" }] },
        ],
      },
    },
    null,
  ]);
  expect(lines(t)[2].payload).not.toHaveProperty("encrypted_content");
});

test("cn codex continue moves the latest thread too", () => {
  const t = thread();
  const result = runCn(["codex", "continue"], { env: t.env, cwd: t.cwd });
  expect(result.status, result.stderr).toBe(0);
  expect(t.record().args.slice(-2)).toStrictEqual(["resume", ID]);
  expect(provider(t)).toBe("concentrate");
});

test("a Concentrate thread is resumed unchanged", () => {
  const t = thread("concentrate");
  const result = runCn(["codex", "resume", ID], { env: t.env, cwd: t.cwd });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("moved this conversation");
  expect(fs.readFileSync(t.rollout, "utf8")).toBe(t.original);
  expect(fs.existsSync(path.join(t.config, "codex-thread-backups"))).toBe(
    false,
  );
});

test("a thread with an unreadable header is refused and left alone", () => {
  const t = thread();
  fs.writeFileSync(t.rollout, `not json\n${body.join("\n")}\n`);
  const result = runCn(["codex", "resume", ID], { env: t.env, cwd: t.cwd });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Continue it with plain codex");
  expect(provider(t)).toBe("openai");
});

test("cn reset codex moves the thread back and keeps turns added on Concentrate", () => {
  const t = thread();
  expect(
    runCn(["codex", "resume", ID], { env: t.env, cwd: t.cwd }).status,
  ).toBe(0);
  fs.appendFileSync(t.rollout, `${reasoning(5, "concentrate-secret")}\n`);
  const result = runCn(["reset", "codex"], { env: t.env });
  expect(result.status, result.stderr).toBe(0);
  expect(provider(t)).toBe("openai");
  expect(fs.readFileSync(t.rollout, "utf8").split("\n")).toStrictEqual([
    ...t.original.split("\n").slice(0, -1),
    line({
      ordinal: 5,
      type: "response_item",
      payload: { type: "reasoning", id: "rs_5", summary: [] },
    }),
    "",
  ]);
  expect(
    fs.readdirSync(path.join(t.config, "codex-thread-backups")),
  ).toHaveLength(0);
});
