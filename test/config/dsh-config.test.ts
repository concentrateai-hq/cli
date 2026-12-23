import fs from "node:fs";
import path from "node:path";
import { test, expect } from "vitest";
import { parse } from "yaml";
import {
  configureDsh,
  dshFiles,
  resetDsh,
} from "../../src/lib/config/dsh-config.js";
import { refreshConfiguredKey } from "../../src/lib/harnesses/tool-config.js";
import { writeKey } from "../../src/lib/config/settings.js";
import { tempDir } from "../helpers.js";

const ROOT = "https://api.concentrate.ai";
const KEY = `sk-cn-v1-${"a".repeat(64)}`;
const NEW_KEY = `sk-cn-v1-${"b".repeat(64)}`;
const models = [
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    context: 200000,
    output: 64000,
    image: true,
    chat_candidate: true,
    reasoning: true,
    efforts: ["none", "low", "medium", "high", "max"],
  },
  {
    id: "deepseek-v4-1-flash",
    name: "DeepSeek V4.1 Flash",
    context: null,
    output: null,
    image: false,
    chat_candidate: true,
    reasoning: true,
    efforts: ["high", "max"],
  },
  {
    id: "chat-only",
    name: "Chat only",
    context: 8000,
    output: 1000,
    image: false,
    chat_candidate: false,
    reasoning: false,
    efforts: null,
  },
];

const PATCH = `# Your patch layer for this dsh profile
- id: settings
  disabled: !!js "!ctx.get('profileContext')"
- id: llm-pi-ai
  config:
    providers:
      openai:
        apiKeyEnv: OPENAI_API_KEY
`;
const CREDENTIALS = `version: 1
records:
  deepseek-account/session:
    kind: grant
    payload: browser
`;

function fixture({ profile = true, credentials = true } = {}) {
  const home = fs.realpathSync(tempDir("cn-dsh-"));
  const env = {
    HOME: home,
    CN_CONFIG_HOME: path.join(home, "cn"),
    CN_OFFLINE: "1",
  };
  const files = dshFiles(env);
  if (profile) {
    fs.mkdirSync(files.profile, { recursive: true });
    fs.writeFileSync(path.join(files.profile, "package.json"), "{}");
    fs.writeFileSync(files.patch, PATCH);
    if (credentials) fs.writeFileSync(files.credentials, CREDENTIALS);
  }
  const read = (file: string) => fs.readFileSync(file, "utf8");
  return { env, files, read };
}

test("DSH Configure adds Concentrate providers and the key beside the user's entries, and Reset restores both files", () => {
  const { env, files, read } = fixture();
  configureDsh(ROOT, KEY, models, env);
  const patch = read(files.patch);
  expect(patch).toContain("# Your patch layer for this dsh profile");
  expect(patch).toContain(`disabled: !!js "!ctx.get('profileContext')"`);
  const entries = parse(patch, {
    customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (s: string) => s }],
  });
  expect(entries).toHaveLength(2);
  expect(entries[1].config.providers).toMatchObject({
    openai: { apiKeyEnv: "OPENAI_API_KEY" },
    concentrate: {
      displayName: "Concentrate",
      api: "openai-responses",
      baseURL: `${ROOT}/v1`,
      apiKeyEnv: "CONCENTRATE_API_KEY",
      headers: { "X-App": "dsh" },
      defaultContextWindow: 128000,
      models: [
        {
          id: "deepseek-v4-1-flash",
          input: ["text"],
          reasoningEfforts: { high: "high", max: "max" },
        },
      ],
    },
    "concentrate-claude": {
      api: "anthropic-messages",
      baseURL: ROOT,
      models: [
        {
          id: "claude-sonnet-5-5",
          input: ["text", "image"],
          contextWindow: 200000,
          maxTokens: 64000,
          reasoningEfforts: { off: "none", low: "low", max: "max" },
          compat: { forceAdaptiveThinking: true },
        },
      ],
    },
  });
  expect(entries[1].config.providers.concentrate.models).toHaveLength(1);
  expect(parse(read(files.credentials))).toEqual({
    version: 1,
    records: {
      "deepseek-account/session": { kind: "grant", payload: "browser" },
    },
    refs: { CONCENTRATE_API_KEY: KEY },
  });

  expect(resetDsh(env)).toEqual({ reset: true, preserved: [] });
  expect(read(files.patch)).toBe(PATCH);
  expect(read(files.credentials)).toBe(CREDENTIALS);
});

test("DSH Configure creates a versioned credentials file, and refreshConfiguredKey replaces its key", () => {
  const { env, files, read } = fixture({ credentials: false });
  configureDsh(ROOT, KEY, models, env);
  writeKey(NEW_KEY, env);
  refreshConfiguredKey(env);
  expect(parse(read(files.credentials))).toEqual({
    version: 1,
    refs: { CONCENTRATE_API_KEY: NEW_KEY },
  });
});

test("DSH Configure refuses before DSH has created its desktop profile", () => {
  const { env, files } = fixture({ profile: false });
  expect(() => configureDsh(ROOT, KEY, models, env)).toThrow(
    "Open DeepSeek Harness once before configuring it, so it creates its settings.",
  );
  expect(fs.existsSync(files.patch)).toBe(false);
  expect(fs.existsSync(files.credentials)).toBe(false);
});
