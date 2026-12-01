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

test.each([
  [
    ["resume", "saved-session"],
    ["--resume", "saved-session"],
  ],
  [["resume"], ["--resume"]],
  [["continue"], ["--continue"]],
  [
    ["--resume", "saved-session"],
    ["--resume", "saved-session"],
  ],
  [["--continue"], ["--continue"]],
])(
  "Claude resume uses Concentrate without assigning a new session or changing saved login: %j",
  (args, forwarded) => {
    const directory = tempDir("cn-existing-claude-");
    const login = path.join(directory, ".credentials.json");
    const original =
      '{"claudeAiOauth":{"accessToken":"synthetic-subscription-token"}}';
    fs.writeFileSync(login, original);
    const { bin, env } = setup({ CLAUDE_CONFIG_DIR: directory });
    const record = fakeTool(bin, "claude");
    const result = runCn(["claude", ...args], { env });
    expect(result.status, result.stderr).toBe(0);
    const seen = record();
    expect(seen.args.includes("--session-id")).toBe(false);
    expect(seen.args.slice(-args.length)).toStrictEqual(forwarded);
    expect(seen.env.ANTHROPIC_BASE_URL).toBe("https://api.concentrate.ai");
    expect(seen.env.CN_CLAUDE_KEY).toBe("sk-test");
    expect(fs.readFileSync(login, "utf8")).toBe(original);
  },
);

test("claude gets Concentrate in its child environment and forwards args after --", () => {
  const { bin, env } = setup({ ANTHROPIC_MODEL: "claude-haiku-4-5" });
  const record = fakeTool(bin, "claude");
  const result = runCn(
    ["claude", "--model", "claude-opus-4-6", "--", "-p", "hello"],
    { env },
  );
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.env.ANTHROPIC_BASE_URL).toBe("https://api.concentrate.ai");
  expect(seen.env.CN_CLAUDE_KEY).toBe("sk-test");
  expect(
    seen.env.ANTHROPIC_API_KEY,
    "the key reaches Claude only through cn's helper",
  ).toBe(undefined);
  expect(
    seen.env.ANTHROPIC_MODEL,
    "--model picks the model; a set ANTHROPIC_MODEL makes /model warn",
  ).toBe(undefined);
  expect(seen.args.slice(0, 1)).toStrictEqual(["--settings"]);
  expect(seen.args[seen.args.indexOf("--model") + 1]).toBe("claude-opus-4-6");
  expect(seen.args.slice(-2)).toStrictEqual(["-p", "hello"]);
  const settings = JSON.parse(seen.args[1]);
  expect(settings.env.ANTHROPIC_MODEL).toBe("");
  expect(settings.apiKeyHelper).toBe("printenv CN_CLAUDE_KEY");
  expect(
    settings.env,
    "credentials are blanked over the user's own settings files",
  ).toMatchObject({
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_USE_BEDROCK: "",
  });
  expect(seen.args.join(" "), "key must never appear in argv").not.toContain(
    "sk-test",
  );
});

test.each([
  "glm-5.3",
  "glm-5.3-flash",
  "zai/glm-5.3",
  "gpt-6-luna",
  "openai/gpt-6-luna",
])(
  "claude lets auto mode checks follow the session's model, including provider-pinned models: %s",
  (model) => {
    const { bin, env } = setup();
    const record = fakeTool(bin, "claude");
    const result = runCn(["claude", "--model", model], { env });
    expect(result.status, result.stderr).toBe(0);
    const seen = record();
    expect(seen.args[seen.args.indexOf("--model") + 1]).toBe(model);
    expect(seen.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(undefined);
    const settings = JSON.parse(seen.args[1]);
    expect(settings.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(undefined);
    // Claude Code's gateway default for the checks is left out, so they use
    // the current model; the launch model stays allowed.
    expect(settings.availableModels).not.toContain("claude-sonnet-5");
    expect(settings.availableModels).toContain(model);
  },
);

test("claude preserves an explicit classifier choice when launching a non-Claude model", () => {
  const { bin, env } = setup({
    CLAUDE_CODE_AUTO_MODE_MODEL: "claude-sonnet-5",
  });
  const record = fakeTool(bin, "claude");
  const result = runCn(["claude", "--model", "glm-5.3"], { env });
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe("claude-sonnet-5");
  expect(JSON.parse(seen.args[1]).env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(
    "claude-sonnet-5",
  );
});

test("claude leaves classifier selection alone for Claude models", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "claude");
  const result = runCn(["claude", "--model", "claude-sonnet-5"], { env });
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(undefined);
  expect(JSON.parse(seen.args[1]).env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(
    undefined,
  );
});

test.each(["glm-5.3", "zai/glm-5.3"])(
  "claude receives catalog context limits for custom and provider-pinned model IDs: %s",
  (model) => {
    const { bin, config, env } = setup();
    const record = fakeTool(bin, "claude");
    fs.writeFileSync(
      path.join(config, "catalog.json"),
      JSON.stringify({
        version: 6,
        fetchedAt: Date.now() / 1000,
        models: [{ id: "glm-5.3", name: "GLM", claude: true, context: 202752 }],
      }),
      { mode: 0o600 },
    );
    const result = runCn(["claude", "--model", model], { env });
    expect(result.status, result.stderr).toBe(0);
    const seen = record();
    expect(seen.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("202752");
    expect(
      JSON.parse(seen.args[1]).env.CLAUDE_CODE_MAX_CONTEXT_TOKENS,
      "automatic limit must not be pinned in settings across switches",
    ).toBe(undefined);
  },
);

test("claude respects a user's explicit context limit instead of the catalog", () => {
  const { bin, config, env } = setup({
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: "100000",
  });
  const record = fakeTool(bin, "claude");
  fs.writeFileSync(
    path.join(config, "catalog.json"),
    JSON.stringify({
      version: 6,
      fetchedAt: Date.now() / 1000,
      models: [{ id: "glm-5.3", name: "GLM", claude: true, context: 202752 }],
    }),
    { mode: 0o600 },
  );
  const result = runCn(["claude", "--model", "glm-5.3"], { env });
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("100000");
  expect(JSON.parse(seen.args[1]).env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe(
    "100000",
  );
});

test.each(["unknown-model", "claude-sonnet-5"])(
  "claude gets no invented context limit for missing metadata or native Claude IDs: %s",
  (model) => {
    const { bin, config, env } = setup();
    const record = fakeTool(bin, "claude");
    fs.writeFileSync(
      path.join(config, "catalog.json"),
      JSON.stringify({
        version: 6,
        fetchedAt: Date.now() / 1000,
        models: [
          {
            id: "claude-sonnet-5",
            name: "Sonnet",
            claude: true,
            context: 1000000,
          },
        ],
      }),
      { mode: 0o600 },
    );
    const result = runCn(["claude", "--model", model], { env });
    expect(result.status, result.stderr).toBe(0);
    const seen = record();
    expect(seen.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe(undefined);
    expect(JSON.parse(seen.args[1]).env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe(
      undefined,
    );
  },
);

const codingModels = Array.from({ length: 133 }, (_, i) => ({
  id: `coding-model-${i}`,
  name: `Coding Model ${i}`,
  claude: true,
}));
const codingPickerOptions = codingModels.map((model) =>
  expect.objectContaining({ model: model.id }),
);

test("claude's picker includes every compatible model beyond the former shortlist", () => {
  const { bin, config, env } = setup();
  const record = fakeTool(bin, "claude");
  fs.writeFileSync(
    path.join(config, "catalog.json"),
    JSON.stringify({
      version: 6,
      fetchedAt: Date.now() / 1000,
      models: [
        ...codingModels,
        { id: "unsupported-model", name: "Unsupported", claude: false },
      ],
    }),
    { mode: 0o600 },
  );
  const result = runCn(["claude", "--model", "coding-model-132"], { env });
  expect(result.status, result.stderr).toBe(0);
  const { modelPicker } = JSON.parse(record().args[1]);
  expect(modelPicker.options.length).toBe(133);
  expect(modelPicker.options[0].model).toBe("coding-model-132");
  expect(modelPicker.options).toEqual(
    expect.arrayContaining(codingPickerOptions),
  );
});

test("claude starts on the newest Sonnet and lists the newest Sonnet, Opus, and DeepSeek Flash first", () => {
  const { bin, config, env } = setup();
  const record = fakeTool(bin, "claude");
  const dated = (id, released) => ({ id, name: id, claude: true, released });
  writeCatalog(config, [
    dated("claude-haiku-5-5", "2026-10-07"),
    dated("claude-opus-4-6", "2026-02-05"),
    dated("claude-opus-5-5", "2026-09-22"),
    dated("claude-sonnet-4-6", "2026-02-17"),
    dated("claude-sonnet-5-5", "2026-09-28"),
    dated("deepseek-v4-1-fast", "2026-10-17"),
    dated("deepseek-v4-1-flash", "2026-09-10"),
  ]);
  const result = runCn(["claude"], { env });
  expect(result.status, result.stderr).toBe(0);
  const { args } = record();
  expect(args[args.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
  const { modelPicker } = JSON.parse(args[1]);
  expect(modelPicker.options).toHaveLength(7);
  expect(modelPicker.options[0].model).toBe("claude-sonnet-5-5");
  expect(modelPicker.options[1].model).toBe("claude-opus-5-5");
  expect(modelPicker.options[2].model).toBe("deepseek-v4-1-flash");
});

test("claude never receives the user's own Anthropic credentials or a bypass flag", () => {
  const { bin, env } = setup();
  const record = path.join(bin, "env.json");
  fs.writeFileSync(
    path.join(bin, "claude"),
    `#!/usr/bin/env node
require("node:fs").writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.env));`,
    { mode: 0o755 },
  );
  const leaky = {
    ANTHROPIC_API_KEY: "some-other-provider-key",
    ANTHROPIC_AUTH_TOKEN: "users-own-token",
    ANTHROPIC_CUSTOM_HEADERS: "X-Secret: 1",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CODE_USE_FOUNDRY: "1",
  };
  expect(runCn(["claude"], { env: { ...env, ...leaky } }).status).toBe(0);
  const seen = JSON.parse(fs.readFileSync(record, "utf8"));
  expect(seen.ANTHROPIC_API_KEY).toBe(undefined);
  expect(seen.ANTHROPIC_AUTH_TOKEN).toBe(undefined);
  expect(seen.ANTHROPIC_CUSTOM_HEADERS).toBe(undefined);
  expect(seen.CLAUDE_CODE_OAUTH_TOKEN).toBe(undefined);
  expect(seen.CLAUDE_CODE_USE_BEDROCK).toBe(undefined);
  expect(seen.CLAUDE_CODE_USE_VERTEX).toBe(undefined);
  expect(seen.CLAUDE_CODE_USE_FOUNDRY).toBe(undefined);
  expect(seen.CN_CLAUDE_KEY).toBe("sk-test");
  expect(seen.ANTHROPIC_BASE_URL).toBe("https://api.concentrate.ai");
});

test("cn claude passes the saved org MCP servers to Claude's profile", () => {
  const { bin, config, env } = setup();
  fakeTool(bin, "claude");
  writeOrgServers(config, "sk-test", {
    docs: { url: "https://docs.example/mcp" },
  });
  const result = runCn(["claude", "--", "-p", "hi"], { env });
  expect(result.status, result.stderr).toBe(0);
  const state = JSON.parse(
    fs.readFileSync(
      path.join(config, "claude-profile", ".claude.json"),
      "utf8",
    ),
  );
  expect(state.mcpServers).toStrictEqual({
    docs: { type: "http", url: "https://docs.example/mcp" },
  });
});

test("claude sends tools up front for every model unless the user chose", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "claude");
  expect(runCn(["claude", "--model", "glm-5.3"], { env }).status).toBe(0);
  let seen = record();
  expect(seen.env.ENABLE_TOOL_SEARCH).toBe("false");
  expect(JSON.parse(seen.args[1]).env.ENABLE_TOOL_SEARCH).toBe("false");

  // A Claude session can switch to a non-Claude model with /model.
  expect(runCn(["claude", "--model", "claude-sonnet-5"], { env }).status).toBe(
    0,
  );
  seen = record();
  expect(seen.env.ENABLE_TOOL_SEARCH).toBe("false");
  expect(JSON.parse(seen.args[1]).env.ENABLE_TOOL_SEARCH).toBe("false");

  const own = { ...env, ENABLE_TOOL_SEARCH: "auto" };
  expect(runCn(["claude", "--model", "glm-5.3"], { env: own }).status).toBe(0);
  seen = record();
  expect(seen.env.ENABLE_TOOL_SEARCH).toBe("auto");
  expect(JSON.parse(seen.args[1]).env.ENABLE_TOOL_SEARCH).toBe(undefined);

  const home = path.join(env.HOME, ".claude");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, "settings.json"),
    JSON.stringify({ env: { ENABLE_TOOL_SEARCH: "true" } }),
  );
  expect(runCn(["claude", "--model", "glm-5.3"], { env }).status).toBe(0);
  expect(JSON.parse(record().args[1]).env.ENABLE_TOOL_SEARCH).toBe(undefined);
});

test("claude keeps the prompt cache reusable unless the user chose", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "claude");
  expect(runCn(["claude", "--model", "glm-5.3"], { env }).status).toBe(0);
  let seen = record();
  let settings = JSON.parse(seen.args[1]);
  expect(settings.promptCacheTtl).toBe(undefined);
  for (const [name, value] of Object.entries({
    CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "0",
    CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP: "1",
  })) {
    expect(seen.env[name]).toBe(value);
    expect(settings.env[name]).toBe(value);
  }

  const home = path.join(env.HOME, ".claude");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, "settings.json"),
    JSON.stringify({ env: { CLAUDE_CODE_ATTRIBUTION_HEADER: "1" } }),
  );
  expect(runCn(["claude", "--model", "glm-5.3"], { env }).status).toBe(0);
  seen = record();
  settings = JSON.parse(seen.args[1]);
  expect(settings.env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe(undefined);
  expect(settings.env.CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP).toBe("1");
});

test("claude turns the advisor off for non-Claude models instead of failing", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "claude");
  let result = runCn(
    ["claude", "--model", "deepseek-v4-pro", "--", "--advisor", "opus"],
    { env },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("advisor needs a Claude model");
  let seen = record();
  expect(seen.env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL).toBe("1");
  expect(JSON.parse(seen.args[1]).env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL).toBe(
    "1",
  );
  expect(seen.args.slice(-2)).toStrictEqual(["--advisor", "opus"]);

  result = runCn(
    ["claude", "--model", "claude-sonnet-5", "--", "--advisor", "opus"],
    { env },
  );
  expect(result.stderr).not.toContain("advisor");
  seen = record();
  expect(seen.env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL).toBe(undefined);

  result = runCn(["claude", "--model", "deepseek-v4-pro"], { env });
  expect(result.stderr).not.toContain("advisor");
  expect(record().env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL).toBe(undefined);
});

test.each([
  [["--chrome"], "--chrome needs a claude.ai subscription sign-in"],
  [["--remote-control", "box"], "--remote-control needs"],
  [["--rc", "--chrome"], "--rc and --chrome need"],
  [["--teleport"], "--teleport needs a claude.ai subscription sign-in"],
])("claude says when %j can't work through Concentrate", (flags, line) => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "claude");
  const result = runCn(["claude", "--", ...flags], { env });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain(line);
  expect(record().args.slice(-flags.length)).toStrictEqual(flags);
});

test("claude refuses --desktop with a clear message", () => {
  const { bin, env } = setup();
  fakeTool(bin, "claude");
  const result = runCn(["claude", "--", "--desktop"], { env });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Run claude --desktop directly");
  expect(fs.existsSync(path.join(bin, "claude.record.json"))).toBe(false);
});

test("claude clears every provider route and names what it cleared", () => {
  const { bin, env } = setup();
  const record = path.join(bin, "env.json");
  fs.writeFileSync(
    path.join(bin, "claude"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.CLAUDE_CONFIG_DIR;
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ env: process.env, args: process.argv.slice(2), copied: JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) }));`,
    { mode: 0o755 },
  );
  const home = path.join(env.HOME, ".claude");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, "settings.json"),
    JSON.stringify({
      theme: "dark",
      env: {
        ANTHROPIC_UNIX_SOCKET: "/tmp/secret-socket",
        CLAUDE_CODE_USE_BEDROCK: "",
        DISABLE_TELEMETRY: "1",
      },
    }),
  );
  const leaky = {
    CLAUDE_CODE_USE_MANTLE: "1",
    ANTHROPIC_BEDROCK_BASE_URL: "https://bedrock.invalid",
    AWS_BEARER_TOKEN_BEDROCK: "bedrock-secret",
    ANTHROPIC_FOUNDRY_API_KEY: "foundry-secret",
    CLAUDE_CODE_SKIP_VERTEX_AUTH: "1",
    ANTHROPIC_PROFILE: "work-profile-x",
  };
  const result = runCn(["claude"], { env: { ...env, ...leaky } });
  expect(result.status, result.stderr).toBe(0);
  const seen = JSON.parse(fs.readFileSync(record, "utf8"));
  for (const name of Object.keys(leaky))
    expect(seen.env[name], name).toBe(undefined);
  const settings = JSON.parse(seen.args[1]);
  expect(settings.env).toMatchObject({
    CLAUDE_CODE_USE_MANTLE: "",
    ANTHROPIC_BEDROCK_BASE_URL: "",
    AWS_BEARER_TOKEN_BEDROCK: "",
  });
  expect(
    "ANTHROPIC_UNIX_SOCKET" in settings.env,
    "an empty value would still count as set",
  ).toBe(false);
  expect(seen.copied).toStrictEqual({
    theme: "dark",
    env: { DISABLE_TELEMETRY: "1" },
  });
  const lines = result.stderr
    .split("\n")
    .filter((line) => line.includes("Cleared"));
  expect(lines).toHaveLength(1);
  for (const name of [...Object.keys(leaky), "ANTHROPIC_UNIX_SOCKET"])
    expect(lines[0]).toContain(name);
  expect(lines[0], "a blank setting is not reported").not.toContain(
    "CLAUDE_CODE_USE_BEDROCK",
  );
  for (const value of ["secret", "bedrock.invalid", "work-profile-x"])
    expect(result.stderr).not.toContain(value);
  expect(
    JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")).env
      .ANTHROPIC_UNIX_SOCKET,
    "the user's own settings are untouched",
  ).toBe("/tmp/secret-socket");
});

test("claude clears a plain API key in the shell without a notice", () => {
  const { bin, env } = setup();
  const record = fakeTool(bin, "claude");
  const result = runCn(["claude"], {
    env: { ...env, ANTHROPIC_API_KEY: "shell-key", ANTHROPIC_AUTH_TOKEN: "t" },
  });
  expect(result.status, result.stderr).toBe(0);
  const seen = record();
  expect(seen.env.ANTHROPIC_API_KEY).toBe(undefined);
  expect(seen.env.ANTHROPIC_AUTH_TOKEN).toBe(undefined);
  expect(result.stderr).not.toContain("Cleared");
});

test("claude prints nothing about routing when nothing was set", () => {
  const { bin, env } = setup();
  fakeTool(bin, "claude");
  const result = runCn(["claude"], { env });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("Cleared");
});

test("claude keeps the session mod for a background session after cn exits", () => {
  const { bin, config, env } = setup();
  const record = fakeTool(bin, "claude");
  expect(runCn(["claude", "--", "--bg", "hi"], { env }).status).toBe(0);
  let seen = record();
  let dir = seen.args[seen.args.indexOf("--plugin-dir") + 1];
  expect(dir.startsWith(path.join(config, "claude-context"))).toBe(true);
  expect(fs.existsSync(path.join(dir, "hooks", "register.mjs"))).toBe(true);
  expect(seen.args, "--bg assigns its own session ID").not.toContain(
    "--session-id",
  );

  expect(runCn(["claude"], { env }).status).toBe(0);
  seen = record();
  dir = seen.args[seen.args.indexOf("--plugin-dir") + 1];
  expect(dir.startsWith(path.join(config, "claude-context"))).toBe(false);
  expect(fs.existsSync(dir), "a foreground session's mod is removed").toBe(
    false,
  );
});
