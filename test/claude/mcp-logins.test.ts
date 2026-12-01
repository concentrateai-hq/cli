import { createCipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "vitest";
import {
  copyMcpLogins,
  mergeMcpLogins,
} from "../../src/lib/claude/claude-mcp-logins.js";
import { fakeTool, runCn, setup, tempDir } from "../helpers.js";

// A stand-in for macOS `security` that keeps generic passwords in a JSON file
// and records each argv, so tests never touch the real keychain.
const FAKE_SECURITY = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const store = path.join(dir, "keychain.json");
const load = () => (fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, "utf8")) : {});
fs.appendFileSync(path.join(dir, "security.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
const words = (line) => [...line.matchAll(/"([^"]*)"|(\\S+)/g)].map((m) => m[1] ?? m[2]);
const opt = (args, flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1]; };
function run(args) {
  const data = load();
  const id = opt(args, "-s") + "|" + opt(args, "-a");
  if (args[0] === "find-generic-password") {
    if (!(id in data)) return 44;
    if (args.includes("-w")) process.stdout.write(data[id] + "\\n");
    return 0;
  }
  if (args[0] === "add-generic-password") {
    if (data[id] !== undefined && !args.includes("-U")) return 45;
    data[id] = Buffer.from(opt(args, "-X"), "hex").toString("utf8");
    fs.writeFileSync(store, JSON.stringify(data));
    return 0;
  }
  return 1;
}
if (process.argv[2] === "-i") {
  let status = 0;
  for (const line of fs.readFileSync(0, "utf8").split("\\n").filter(Boolean)) status = run(words(line)) || status;
  process.exit(status);
}
process.exit(run(process.argv.slice(2)));
`;

const SERVICE = "Claude Code-credentials";
const suffix = (dir) =>
  "-" + createHash("sha256").update(dir).digest("hex").slice(0, 8);

const login = (token, expiresAt?) => ({
  serverName: "linear",
  serverUrl: "https://mcp.example.test/mcp",
  accessToken: token,
  refreshToken: `${token}-refresh`,
  ...(expiresAt === undefined ? {} : { expiresAt }),
  clientId: "client",
});

function fixture() {
  const home = fs.realpathSync(tempDir("cn-mcp-logins-"));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "security"), FAKE_SECURITY, { mode: 0o755 });
  const profile = path.join(home, "cn", "claude-profile");
  const env = {
    HOME: home,
    USER: "tester",
    PATH: `${bin}:${path.dirname(process.execPath)}`,
  };
  const store = path.join(bin, "keychain.json");
  const keychain = () =>
    fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, "utf8")) : {};
  const setItem = (service, value) =>
    fs.writeFileSync(
      store,
      JSON.stringify({ ...keychain(), [`${service}|tester`]: value }),
    );
  const item = (service) =>
    JSON.parse(keychain()[`${service}|tester`] ?? "null");
  const log = () => fs.readFileSync(path.join(bin, "security.log"), "utf8");
  return {
    home,
    profile,
    env,
    setItem,
    item,
    log,
    target: SERVICE + suffix(profile),
  };
}

// How Claude seals sign-ins it moves out of a long keychain item.
function seal(key, sections) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(sections), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

test("macOS: plain Claude's MCP sign-ins reach the profile's keychain item, and nothing else", () => {
  const { profile, env, setItem, item, log, target } = fixture();
  setItem(
    SERVICE,
    JSON.stringify({
      claudeAiOauth: { accessToken: "subscription-token" },
      mcpOAuth: { "linear|1": login("plain-token", 2000) },
      mcpOAuthClientConfig: { "linear|1": { clientSecret: "client-secret" } },
    }),
  );
  setItem(
    target,
    JSON.stringify({
      organizationUuid: "kept",
      mcpOAuth: { "own|2": login("own", 5) },
    }),
  );
  expect(copyMcpLogins(env, profile, "darwin")).toBe(null);
  expect(item(target)).toStrictEqual({
    organizationUuid: "kept",
    mcpOAuth: {
      "own|2": login("own", 5),
      "linear|1": login("plain-token", 2000),
    },
    mcpOAuthClientConfig: { "linear|1": { clientSecret: "client-secret" } },
  });
  expect(item(SERVICE).claudeAiOauth).toStrictEqual({
    accessToken: "subscription-token",
  });
  expect(log()).not.toContain("plain-token");
  expect(log()).not.toContain(Buffer.from("plain-token").toString("hex"));
  expect(fs.existsSync(path.join(profile, ".storage-write.lock"))).toBe(false);
});

test("macOS: a custom CLAUDE_CONFIG_DIR is read from its own keychain item, falling back to its file", () => {
  const { home, profile, env, setItem, item, target } = fixture();
  const custom = path.join(home, "custom");
  setItem(
    SERVICE + suffix(custom),
    JSON.stringify({ mcpOAuth: { "a|1": login("from-item") } }),
  );
  copyMcpLogins({ ...env, CLAUDE_CONFIG_DIR: custom }, profile, "darwin");
  expect(item(target).mcpOAuth).toStrictEqual({ "a|1": login("from-item") });
  const other = path.join(home, "other");
  fs.mkdirSync(other);
  fs.writeFileSync(
    path.join(other, ".credentials.json"),
    JSON.stringify({ mcpOAuth: { "b|1": login("from-file") } }),
  );
  copyMcpLogins({ ...env, CLAUDE_CONFIG_DIR: other }, profile, "darwin");
  expect(item(target).mcpOAuth).toStrictEqual({
    "a|1": login("from-item"),
    "b|1": login("from-file"),
  });
});

test("macOS: sign-ins Claude moved to its encrypted overflow item are read too", () => {
  const { profile, env, setItem, item, target } = fixture();
  const key = randomBytes(32).toString("base64");
  setItem(
    SERVICE,
    JSON.stringify({
      mcpOAuth: { "main|1": login("main") },
      keychainOverflow: { slot: "b", key },
    }),
  );
  setItem(
    `${SERVICE}-overflow-b`,
    seal(key, { mcpOAuth: { "moved|1": login("moved") } }),
  );
  copyMcpLogins(env, profile, "darwin");
  expect(item(target)).toStrictEqual({
    mcpOAuth: { "main|1": login("main"), "moved|1": login("moved") },
  });
});

test("macOS: sign-ins that would make the item too long for security -i are left out and reported", () => {
  const { profile, env, setItem, item, target } = fixture();
  setItem(
    SERVICE,
    JSON.stringify({
      mcpOAuth: {
        "a|1": login("x".repeat(600)),
        "b|1": login("y".repeat(600)),
      },
    }),
  );
  expect(copyMcpLogins(env, profile, "darwin")).toBe(
    "cn: 1 MCP sign-in from Claude didn't fit in cn's keychain item; sign in with /mcp.",
  );
  expect(Object.keys(item(target).mcpOAuth)).toStrictEqual(["a|1"]);
});

test.each([
  ["the storage is shared", { CLAUDE_SECURESTORAGE_CONFIG_DIR: "/shared" }],
  ["security isn't on PATH", { PATH: "/nonexistent" }],
])("macOS: nothing is copied when %s", (_, extra) => {
  const { profile, env, setItem, item, target } = fixture();
  setItem(SERVICE, JSON.stringify({ mcpOAuth: { "a|1": login("t") } }));
  expect(copyMcpLogins({ ...env, ...extra }, profile, "darwin")).toBe(null);
  expect(item(target)).toBe(null);
});

test("macOS: nothing is written while a running Claude holds the credential lock", () => {
  const { profile, env, setItem, item, target } = fixture();
  setItem(SERVICE, JSON.stringify({ mcpOAuth: { "a|1": login("t") } }));
  fs.mkdirSync(path.join(profile, ".storage-write.lock"), { recursive: true });
  expect(copyMcpLogins(env, profile, "darwin")).toBe(null);
  expect(item(target)).toBe(null);
});

test("macOS: a stale credential lock is taken over", () => {
  const { profile, env, setItem, item, target } = fixture();
  setItem(SERVICE, JSON.stringify({ mcpOAuth: { "a|1": login("t") } }));
  const lock = path.join(profile, ".storage-write.lock");
  fs.mkdirSync(lock, { recursive: true });
  fs.utimesSync(lock, new Date(0), new Date(0));
  copyMcpLogins(env, profile, "darwin");
  expect(item(target).mcpOAuth).toStrictEqual({ "a|1": login("t") });
});

test("macOS: an unreadable profile item is left alone and reported", () => {
  const { profile, env, setItem, item, target } = fixture();
  setItem(SERVICE, JSON.stringify({ mcpOAuth: { "a|1": login("t") } }));
  setItem(target, "not json");
  expect(copyMcpLogins(env, profile, "darwin")).toBe(
    "cn: couldn't copy your MCP sign-ins from Claude this time.",
  );
  expect(fs.existsSync(path.join(profile, ".storage-write.lock"))).toBe(false);
  expect(() => item(target)).toThrow();
});

test("Linux: sign-ins are merged into the profile's .credentials.json, private to the user", () => {
  const { home, profile, env } = fixture();
  fs.mkdirSync(path.join(home, ".claude"));
  fs.writeFileSync(
    path.join(home, ".claude", ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: { accessToken: "subscription-token" },
      mcpOAuth: { "a|1": login("t") },
    }),
  );
  fs.mkdirSync(profile, { recursive: true });
  const file = path.join(profile, ".credentials.json");
  fs.writeFileSync(file, JSON.stringify({ other: true }));
  expect(copyMcpLogins(env, profile, "linux")).toBe(null);
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toStrictEqual({
    other: true,
    mcpOAuth: { "a|1": login("t") },
  });
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
});

test("Linux: nothing is written when plain Claude has no MCP sign-ins", () => {
  const { profile, env } = fixture();
  expect(copyMcpLogins(env, profile, "linux")).toBe(null);
  expect(fs.existsSync(path.join(profile, ".credentials.json"))).toBe(false);
});

test.each([
  ["a sign-in cn lacks is added", {}, { "s|1": login("new", 10) }],
  [
    "plain Claude's later sign-in replaces cn's",
    { "s|1": login("old", 5) },
    { "s|1": login("new", 10) },
  ],
  [
    "an equal expiry takes plain Claude's",
    { "s|1": login("old", 10) },
    { "s|1": login("new", 10) },
  ],
  [
    "cn's later sign-in stays",
    { "s|1": login("cn", 20) },
    { "s|1": login("cn", 20) },
  ],
])("merge: %s", (_, ours, expected) => {
  const { merged } = mergeMcpLogins(
    { mcpOAuth: { "s|1": login("new", 10) } },
    { mcpOAuth: ours },
  );
  expect(merged.mcpOAuth).toStrictEqual(expected);
});

test("merge: sign-ins without a token, or malformed, are not copied", () => {
  const target = { mcpOAuth: { "kept|1": login("cn") } };
  const { merged } = mergeMcpLogins(
    {
      mcpOAuth: {
        "kept|1": { serverName: "kept", accessToken: "" },
        "bad|1": { accessToken: 5 },
        "late|1": { accessToken: "t", expiresAt: "soon" },
        "none|1": "text",
      },
    },
    target,
  );
  expect(merged).toBe(target);
});

test("merge: a client secret moves with its sign-in, and one for a replaced client is dropped", () => {
  const { merged } = mergeMcpLogins(
    {
      mcpOAuth: { "a|1": login("new"), "b|1": login("new") },
      mcpOAuthClientConfig: { "a|1": { clientSecret: "a-secret" } },
    },
    {
      mcpOAuth: { "b|1": login("old") },
      mcpOAuthClientConfig: { "b|1": { clientSecret: "stale" } },
    },
  );
  expect(merged.mcpOAuthClientConfig).toStrictEqual({
    "a|1": { clientSecret: "a-secret" },
  });
});

const profileLogins = (env) => {
  const profile = path.join(env.CN_CONFIG_HOME, "claude-profile");
  if (process.platform !== "darwin")
    return JSON.parse(
      fs.readFileSync(path.join(profile, ".credentials.json"), "utf8"),
    ).mcpOAuth;
  const store = JSON.parse(
    fs.readFileSync(path.join(env.PATH.split(":")[0], "keychain.json"), "utf8"),
  );
  return JSON.parse(store[`${SERVICE}${suffix(profile)}|tester`]).mcpOAuth;
};

test("cn claude copies MCP sign-ins before Claude starts", () => {
  const { bin, env } = setup({ USER: "tester" });
  fs.writeFileSync(path.join(bin, "security"), FAKE_SECURITY, { mode: 0o755 });
  const credentials = JSON.stringify({ mcpOAuth: { "a|1": login("t") } });
  fs.mkdirSync(path.join(env.HOME, ".claude"));
  fs.writeFileSync(
    path.join(env.HOME, ".claude", ".credentials.json"),
    credentials,
  );
  fs.writeFileSync(
    path.join(bin, "keychain.json"),
    JSON.stringify({ [`${SERVICE}|tester`]: credentials }),
  );
  fakeTool(bin, "claude");
  const result = runCn(["claude"], { env });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("MCP sign-in");
  expect(profileLogins(env)).toStrictEqual({ "a|1": login("t") });
});
