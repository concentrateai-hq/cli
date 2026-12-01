import fs from "node:fs";
import path from "node:path";
import { test, expect } from "vitest";
import {
  fakeTool,
  runCn,
  tempDir,
  setup,
  writeCatalog,
  writeOrgServers,
} from "../helpers.js";
import { modelsFor } from "../../src/lib/catalog.js";
import { writeCodexCatalog } from "../../src/lib/harnesses/pickers.js";

test("codex gets per-run provider overrides and the key only in env", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "codex");
  const result = runCn(["codex", "--", "exec", "hi"], { env });
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.env.CONCENTRATE_API_KEY).toBe("sk-test");
  const joined = seen.args.join("\n");
  expect(joined).toMatch(/model_provider="concentrate"/);
  expect(joined).toMatch(/model_catalog_json=/);
  expect(joined).toMatch(
    /model_providers\.concentrate\.base_url="https:\/\/api\.concentrate\.ai\/v1"/,
  );
  expect(joined).toMatch(
    /model_providers\.concentrate\.env_key="CONCENTRATE_API_KEY"/,
  );
  expect(joined).not.toContain("sk-test");
  expect(seen.args[seen.args.indexOf("-m") + 1]).toBe("gpt-6.1-terra");
  expect(seen.args.slice(-2)).toStrictEqual(["exec", "hi"]);
});

test("codex omits env_key when the saved provider already has a credential helper", () => {
  const { bin, env } = setup();
  const codexHome = env.CODEX_HOME;
  const record = fakeTool(bin, "codex");
  fs.writeFileSync(
    path.join(codexHome, "config.toml"),
    '[model_providers.concentrate.auth]\ncommand = "/tmp/helper"\n',
  );
  expect(runCn(["codex", "--", "exec", "hi"], { env }).status).toBe(0);
  expect(record().args.join("\n")).not.toContain("env_key");
  fs.writeFileSync(path.join(codexHome, "config.toml"), 'model = "x"\n');
  expect(runCn(["codex", "--", "exec", "hi"], { env }).status).toBe(0);
  expect(record().args.join("\n")).toMatch(/env_key="CONCENTRATE_API_KEY"/);
});

test("codex runs without the shared background server", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "codex");
  const result = runCn(["codex", "--", "exec", "hi"], { env });
  expect(result.status, result.stderr).toBe(0);
  expect(record().args).toContain("--no-daemon");
});

test("codex offers only GPT-5.6 and newer models", async () => {
  const models = [
    { id: "gpt-5.5", codex: true, chat_candidate: true },
    { id: "gpt-5.6-sol", codex: true, chat_candidate: true },
    { id: "azure/gpt-6.1-terra", codex: true, chat_candidate: true },
    { id: "gpt-6", codex: true, chat_candidate: true },
    { id: "gpt-5", codex: true, chat_candidate: true },
    { id: "gpt-4.1", codex: true, chat_candidate: true },
    { id: "o3", codex: true, chat_candidate: true },
    { id: "gpt-oss-120b", codex: true, chat_candidate: true },
    { id: "claude-sonnet-5-5", codex: true, chat_candidate: true },
    { id: "gemini-3.8-flash", codex: true, chat_candidate: true },
  ];
  const offered = modelsFor("codex", models);
  expect(offered).toHaveLength(3);
  expect(offered).toMatchObject([
    { id: "gpt-5.6-sol" },
    { id: "azure/gpt-6.1-terra" },
    { id: "gpt-6" },
  ]);
});

test.each(["grok-4.7", "gpt-5.5"])(
  "a saved %s Codex default falls back, and --model refuses it",
  (model) => {
    const { bin, env } = setup();
    const record = fakeTool(bin, "codex");
    fs.writeFileSync(
      path.join(env.CN_CONFIG_HOME, "config.json"),
      JSON.stringify({ models: { codex: model } }),
      { mode: 0o600 },
    );
    const result = runCn(["codex", "--", "exec", "hi"], { env });
    expect(result.status, result.stderr).toBe(0);
    const { args } = record();
    expect(args[args.indexOf("-m") + 1]).toBe("gpt-6.1-terra");
    const refused = runCn(["codex", "--model", model], { env });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain(
      `Codex supports GPT-5.6 and newer models through Concentrate for now. ${model} is not supported.`,
    );
  },
);

test("codex --model accepts a provider-prefixed GPT-5.6 model", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "codex");
  const result = runCn(
    ["codex", "--model", "azure/gpt-5.6-sol", "--", "exec", "hi"],
    { env },
  );
  expect(result.status, result.stderr).toBe(0);
  const { args } = record();
  expect(args[args.indexOf("-m") + 1]).toBe("azure/gpt-5.6-sol");
});

test("codex stops with a clear message when the key has no GPT-5.6 or newer model", () => {
  const { bin, config, env } = setup();
  fakeTool(bin, "codex");
  writeCatalog(config, [
    { id: "gpt-5.5", name: "GPT-5.5", codex: true, chat_candidate: true },
  ]);
  const result = runCn(["codex", "--", "exec", "hi"], { env });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Codex supports GPT-5.6 and newer models through Concentrate for now, and none are available to this key. Run cn models to see the models it can use.",
  );
});

test("cn model codex refuses an older GPT model and saves nothing", () => {
  const { config, env } = setup();
  const result = runCn(["model", "codex", "gpt-5.5"], { env });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain(
    "Codex supports GPT-5.6 and newer models through Concentrate for now. Run cn models codex to see them.",
  );
  expect(fs.existsSync(path.join(config, "config.json"))).toBe(false);
});

test("codex resumes directly with the original session ID and Concentrate settings", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "codex");
  const session = "01a1830a-36f8-76c0-acb6-e82b2183af2b";
  const result = runCn(["codex", "resume", session], { env });
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.args.slice(-2)).toStrictEqual(["resume", session]);
  expect(seen.args.includes("--remote")).toBe(false);
  expect(seen.args.join("\n")).toMatch(/model_provider="concentrate"/);
  expect(seen.env.CONCENTRATE_API_KEY).toBe("sk-test");
});

test("the Codex catalog ranks models in cn's order, first model first", async () => {
  const dir = tempDir();
  const fakeCodex = path.join(dir, "codex");
  fakeTool(dir, "codex");
  const file = writeCodexCatalog(
    fakeCodex,
    [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ],
    path.join(dir, "models.json"),
  );
  expect(JSON.parse(fs.readFileSync(file, "utf8")).models).toMatchObject([
    { slug: "a", priority: 1 },
    { slug: "b", priority: 2 },
    { slug: "c", priority: 3 },
  ]);
});

test("codex gets org MCP servers as overrides, except names the user defines", () => {
  const { bin, config, env } = setup();
  const record = fakeTool(bin, "codex");
  writeOrgServers(config, "sk-test", {
    docs: { url: "https://docs.example/mcp" },
    mine: { url: "https://org.example/mcp" },
    forwarded: { url: "https://org.example/f" },
    inline: { url: "https://org.example/i" },
  });
  fs.writeFileSync(
    path.join(env.CODEX_HOME, "config.toml"),
    '[mcp_servers.mine]\ncommand = "echo"\n',
  );
  const result = runCn(
    [
      "codex",
      "--",
      "-c",
      'mcp_servers.forwarded.command="x"',
      "-c",
      'mcp_servers.inline={command="y"}',
      "exec",
      "hi",
    ],
    { env },
  );
  expect(result.status, result.stderr).toBe(0);
  const joined = record().args.join("\n");
  expect(joined).toContain('mcp_servers.docs.url="https://docs.example/mcp"');
  expect(joined).not.toContain("mcp_servers.mine.url");
  expect(joined).not.toContain("mcp_servers.forwarded.url");
  expect(joined).not.toContain("mcp_servers.inline.url");
});
