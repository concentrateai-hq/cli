import fs from "node:fs";
import path from "node:path";
import { test, expect } from "vitest";
import { prepareClaudeProfile } from "../../src/lib/claude/claude-profile.js";
import { removeStale } from "../../src/lib/claude/claude-share.js";
import { tempDir } from "../helpers.js";

const setup = (prefix: string) => {
  const root = tempDir(prefix);
  const source = path.join(root, "claude");
  fs.mkdirSync(source);
  const env = {
    HOME: root,
    CN_CONFIG_HOME: path.join(root, "cn"),
    CLAUDE_CONFIG_DIR: source,
  };
  return {
    root,
    source,
    env,
    profile: path.join(root, "cn", "claude-profile"),
    backups: path.join(root, "cn", "claude-profile-backups"),
  };
};
const read = (file: string) => fs.readFileSync(file, "utf8");
const readJson = (file: string) => JSON.parse(read(file));
const write = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    typeof value === "string" ? value : JSON.stringify(value),
  );
};
const launch = (env: Record<string, string>) => {
  const session = prepareClaudeProfile(env);
  session.cleanup();
  return session;
};
const past = (file: string, seconds: number) => {
  const at = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, at, at);
};

test("skills, commands, agents and memory added under cn land in the user's own setup", () => {
  const { source, env, profile } = setup("cn-share-add-");
  const session = prepareClaudeProfile(env);
  write(path.join(profile, "skills", "review", "SKILL.md"), "skill");
  write(path.join(profile, "commands", "go.md"), "command");
  write(path.join(profile, "agents", "helper.md"), "agent");
  fs.writeFileSync(path.join(profile, "CLAUDE.md"), "remember this");
  session.cleanup();
  expect(read(path.join(source, "skills", "review", "SKILL.md"))).toBe("skill");
  expect(read(path.join(source, "commands", "go.md"))).toBe("command");
  expect(read(path.join(source, "agents", "helper.md"))).toBe("agent");
  expect(read(path.join(source, "CLAUDE.md"))).toBe("remember this");
  launch(env);
  expect(read(path.join(profile, "agents", "helper.md"))).toBe("agent");
  expect(read(path.join(profile, "CLAUDE.md"))).toBe("remember this");
});

test("a plugin installed under cn stays enabled, and plain claude can find it", () => {
  const { source, env, profile } = setup("cn-share-plugin-");
  write(path.join(source, "settings.json"), {
    model: "opus",
    enabledPlugins: { "mine@official": true },
  });
  const session = prepareClaudeProfile(env);
  // What Claude saves when a plugin is installed in the profile.
  const installPath = path.join(profile, "plugins", "cache", "m", "tool");
  write(path.join(installPath, "plugin.json"), "{}");
  write(path.join(profile, "plugins", "installed_plugins.json"), {
    version: 2,
    plugins: { "tool@m": [{ scope: "user", installPath }] },
  });
  write(path.join(profile, "plugins", "known_marketplaces.json"), {
    m: { installLocation: path.join(profile, "plugins", "marketplaces", "m") },
  });
  write(path.join(profile, "settings.json"), {
    ...readJson(path.join(profile, "settings.json")),
    model: "cn-only",
    enabledPlugins: { "mine@official": true, "tool@m": true },
    extraKnownMarketplaces: {
      m: { source: { source: "github", repo: "a/m" } },
    },
  });
  session.cleanup();
  const plugins = path.join(source, "plugins");
  expect(
    readJson(path.join(plugins, "installed_plugins.json")).plugins["tool@m"][0]
      .installPath,
  ).toBe(path.join(plugins, "cache", "m", "tool"));
  expect(
    readJson(path.join(plugins, "known_marketplaces.json")).m.installLocation,
  ).toBe(path.join(plugins, "marketplaces", "m"));
  // The plugin and marketplace reach the user's settings; cn's model does not.
  expect(readJson(path.join(source, "settings.json"))).toStrictEqual({
    model: "opus",
    enabledPlugins: { "mine@official": true, "tool@m": true },
    extraKnownMarketplaces: {
      m: { source: { source: "github", repo: "a/m" } },
    },
  });
  launch(env);
  const settings = readJson(path.join(profile, "settings.json"));
  expect(settings.model).toBe("cn-only");
  expect(settings.enabledPlugins).toStrictEqual({
    "mine@official": true,
    "tool@m": true,
  });
  expect(Object.keys(settings.extraKnownMarketplaces)).toStrictEqual(["m"]);
  // It stays on later launches too.
  launch(env);
  expect(
    readJson(path.join(profile, "settings.json")).enabledPlugins["tool@m"],
  ).toBe(true);
});

test("a plugin the user turns off or removes in their own settings follows them", () => {
  const { source, env, profile } = setup("cn-share-plugin-removed-");
  const user = path.join(source, "settings.json");
  write(user, { enabledPlugins: { "a@m": true, "b@m": true } });
  launch(env);
  write(user, { enabledPlugins: { "b@m": false } });
  launch(env);
  expect(
    readJson(path.join(profile, "settings.json")).enabledPlugins,
  ).toStrictEqual({ "b@m": false });
});

test("an older cn's copied folders are merged into the user's without replacing anything", () => {
  const { source, env, profile } = setup("cn-share-migrate-");
  write(path.join(source, "skills", "shared.md"), "user version");
  write(path.join(source, "plugins", "known_marketplaces.json"), {
    official: { installLocation: "/user/path" },
  });
  // What an older cn left behind as real files and folders.
  write(path.join(profile, "skills", "shared.md"), "old copy");
  write(path.join(profile, "skills", "only-in-cn", "SKILL.md"), "added");
  write(path.join(profile, "commands", "go.md"), "command");
  write(path.join(profile, "plugins", "known_marketplaces.json"), {
    official: { installLocation: "/profile/path" },
    extra: { installLocation: "/profile/extra" },
  });
  launch(env);
  expect(read(path.join(source, "skills", "shared.md"))).toBe("user version");
  expect(read(path.join(source, "skills", "only-in-cn", "SKILL.md"))).toBe(
    "added",
  );
  expect(read(path.join(source, "commands", "go.md"))).toBe("command");
  expect(
    readJson(path.join(source, "plugins", "known_marketplaces.json")),
  ).toStrictEqual({
    official: { installLocation: "/user/path" },
    extra: { installLocation: "/profile/extra" },
  });
  for (const name of ["skills", "commands", "plugins"])
    expect(fs.lstatSync(path.join(profile, name)).isSymbolicLink()).toBe(true);
  // The old copies are gone once merged.
  expect(
    fs.readdirSync(profile).filter((name) => name.includes(".cn-")),
  ).toStrictEqual([]);
});

test("a memory file saved over the link goes back to the user's file when newer", () => {
  const { source, env, profile, backups } = setup("cn-share-replaced-");
  write(path.join(source, "CLAUDE.md"), "before");
  past(path.join(source, "CLAUDE.md"), 60);
  launch(env);
  // Saved by replacing the file, which swaps the link for a real file.
  write(path.join(profile, ".tmp"), "edited under cn");
  fs.renameSync(path.join(profile, ".tmp"), path.join(profile, "CLAUDE.md"));
  launch(env);
  expect(read(path.join(source, "CLAUDE.md"))).toBe("edited under cn");
  expect(fs.lstatSync(path.join(profile, "CLAUDE.md")).isSymbolicLink()).toBe(
    true,
  );
  expect(
    fs.readdirSync(backups).map((name) => read(path.join(backups, name))),
  ).toStrictEqual(["before"]);
});

test("the user's own newer memory file wins; cn's copy is kept as a backup", () => {
  const { source, env, profile, backups } = setup("cn-share-user-newer-");
  write(path.join(profile, "CLAUDE.md"), "old cn copy");
  past(path.join(profile, "CLAUDE.md"), 60);
  write(path.join(source, "CLAUDE.md"), "user's newer");
  write(path.join(profile, "keybindings.json"), "only under cn");
  launch(env);
  expect(read(path.join(source, "CLAUDE.md"))).toBe("user's newer");
  expect(read(path.join(source, "keybindings.json"))).toBe("only under cn");
  expect(
    fs.readdirSync(backups).map((name) => read(path.join(backups, name))),
  ).toStrictEqual(["old cn copy"]);
});

test("a dotfile link in the user's setup is followed, not replaced", () => {
  const { root, source, env, profile } = setup("cn-share-dotfiles-");
  write(path.join(root, "dotfiles", "CLAUDE.md"), "old");
  past(path.join(root, "dotfiles", "CLAUDE.md"), 60);
  fs.symlinkSync(
    path.join(root, "dotfiles", "CLAUDE.md"),
    path.join(source, "CLAUDE.md"),
  );
  write(path.join(profile, "CLAUDE.md"), "new");
  launch(env);
  expect(fs.lstatSync(path.join(source, "CLAUDE.md")).isSymbolicLink()).toBe(
    true,
  );
  expect(read(path.join(root, "dotfiles", "CLAUDE.md"))).toBe("new");
});

test("copies left behind by a crash are removed once clearly stale", () => {
  const { env, profile } = setup("cn-share-stale-");
  launch(env);
  const left = path.join(profile, ".skills.cn-0123456789ab");
  write(path.join(left, "x.md"), "left");
  const other = path.join(profile, ".notes");
  write(other, "not cn's");
  removeStale(profile);
  expect(fs.existsSync(left)).toBe(true); // may belong to a running launch
  removeStale(profile, Date.now() + 2 * 60 * 60 * 1000);
  expect(fs.existsSync(left)).toBe(false);
  expect(fs.existsSync(other)).toBe(true);
});

const setSync = (env: Record<string, string>, claudeSync: boolean) =>
  write(path.join(env.CN_CONFIG_HOME, "config.json"), { claudeSync });

test("with Claude sync off, changes under cn stay in cn's profile", () => {
  const { source, env, profile } = setup("cn-share-off-");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine");
  write(path.join(source, "CLAUDE.md"), "user memory");
  setSync(env, false);
  const session = prepareClaudeProfile(env);
  for (const name of ["skills", "CLAUDE.md"])
    expect(fs.lstatSync(path.join(profile, name)).isSymbolicLink()).toBe(false);
  expect(read(path.join(profile, "skills", "mine", "SKILL.md"))).toBe("mine");
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  fs.writeFileSync(path.join(profile, "CLAUDE.md"), "cn memory");
  session.cleanup();
  expect(fs.existsSync(path.join(source, "skills", "cn-only"))).toBe(false);
  expect(read(path.join(source, "CLAUDE.md"))).toBe("user memory");
  expect(fs.readdirSync(source).sort()).toEqual([
    "CLAUDE.md",
    "projects",
    "skills",
  ]);
});

test("turning Claude sync off replaces the links with copies and leaves the user's folder alone", () => {
  const { source, env, profile } = setup("cn-share-on-off-");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine");
  write(path.join(source, "CLAUDE.md"), "user memory");
  launch(env);
  expect(fs.lstatSync(path.join(profile, "skills")).isSymbolicLink()).toBe(
    true,
  );
  setSync(env, false);
  for (let i = 0; i < 2; i++) launch(env); // twice: switching is idempotent
  for (const name of ["skills", "CLAUDE.md", "plugins"])
    expect(fs.lstatSync(path.join(profile, name)).isSymbolicLink()).toBe(false);
  expect(read(path.join(source, "skills", "mine", "SKILL.md"))).toBe("mine");
  expect(read(path.join(source, "CLAUDE.md"))).toBe("user memory");
  expect(read(path.join(profile, "skills", "mine", "SKILL.md"))).toBe("mine");
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  expect(fs.existsSync(path.join(source, "skills", "cn-only"))).toBe(false);
});

test("with Claude sync off, a linked user folder is copied, not linked to", () => {
  const { root, source, env, profile } = setup("cn-share-off-dotfiles-");
  write(path.join(root, "dotfiles", "skills", "mine", "SKILL.md"), "mine");
  fs.symlinkSync(
    path.join(root, "dotfiles", "skills"),
    path.join(source, "skills"),
  );
  setSync(env, false);
  launch(env);
  expect(fs.lstatSync(path.join(profile, "skills")).isSymbolicLink()).toBe(
    false,
  );
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  expect(fs.existsSync(path.join(root, "dotfiles", "skills", "cn-only"))).toBe(
    false,
  );
});

test("turning Claude sync back on shares again, carrying what cn's copy added", () => {
  const { source, env, profile, backups } = setup("cn-share-off-on-");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine");
  write(path.join(source, "CLAUDE.md"), "user memory");
  setSync(env, false);
  const session = prepareClaudeProfile(env);
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  fs.writeFileSync(path.join(profile, "CLAUDE.md"), "cn memory");
  past(path.join(source, "CLAUDE.md"), 60);
  setSync(env, true);
  launch(env);
  session.cleanup();
  expect(fs.lstatSync(path.join(profile, "skills")).isSymbolicLink()).toBe(
    true,
  );
  expect(read(path.join(source, "skills", "cn-only", "SKILL.md"))).toBe("cn");
  expect(read(path.join(source, "skills", "mine", "SKILL.md"))).toBe("mine");
  expect(read(path.join(source, "CLAUDE.md"))).toBe("cn memory");
  expect(
    fs.readdirSync(backups).map((name) => read(path.join(backups, name))),
  ).toEqual(["user memory"]);
});

// Every file under a folder, with its contents, to tell it was not changed.
const snapshot = (dir: string): Record<string, string> =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((name) => fs.lstatSync(path.join(dir, name)).isFile())
      .map((name) => [name, read(path.join(dir, name))]),
  );

test("with Claude sync off, what is added under cn stays across launches", () => {
  const { source, env, profile } = setup("cn-share-off-keep-");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine");
  write(path.join(source, "CLAUDE.md"), "user memory");
  past(path.join(source, "CLAUDE.md"), 60);
  setSync(env, false);
  launch(env);
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  write(path.join(profile, "agents", "helper.md"), "agent");
  write(path.join(profile, "commands", "go.md"), "command");
  fs.writeFileSync(path.join(profile, "CLAUDE.md"), "cn memory");
  for (let i = 0; i < 2; i++) launch(env);
  expect(read(path.join(profile, "skills", "cn-only", "SKILL.md"))).toBe("cn");
  expect(read(path.join(profile, "agents", "helper.md"))).toBe("agent");
  expect(read(path.join(profile, "commands", "go.md"))).toBe("command");
  expect(read(path.join(profile, "CLAUDE.md"))).toBe("cn memory");
  expect(read(path.join(profile, "skills", "mine", "SKILL.md"))).toBe("mine");
  expect(fs.existsSync(path.join(source, "skills", "cn-only"))).toBe(false);
  expect(read(path.join(source, "CLAUDE.md"))).toBe("user memory");
});

test("with Claude sync off, new and changed things in the user's folder are added", () => {
  const { source, env, profile, backups } = setup("cn-share-off-add-");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine");
  write(path.join(source, "CLAUDE.md"), "user memory");
  setSync(env, false);
  launch(env);
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  fs.writeFileSync(path.join(profile, "CLAUDE.md"), "cn memory");
  past(path.join(profile, "CLAUDE.md"), 60);
  past(path.join(profile, "skills", "mine", "SKILL.md"), 60);
  write(path.join(source, "skills", "later", "SKILL.md"), "later");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine, edited");
  write(path.join(source, "CLAUDE.md"), "user memory, edited");
  launch(env);
  expect(read(path.join(profile, "skills", "later", "SKILL.md"))).toBe("later");
  expect(read(path.join(profile, "skills", "mine", "SKILL.md"))).toBe(
    "mine, edited",
  );
  expect(read(path.join(profile, "skills", "cn-only", "SKILL.md"))).toBe("cn");
  // The newer memory file wins; cn's older one is kept as a backup.
  expect(read(path.join(profile, "CLAUDE.md"))).toBe("user memory, edited");
  expect(
    fs.readdirSync(backups).map((name) => read(path.join(backups, name))),
  ).toStrictEqual(["cn memory"]);
});

test("with Claude sync off, nothing is written to the user's folder", () => {
  const { root, source, env, profile } = setup("cn-share-off-readonly-");
  write(path.join(source, "skills", "mine", "SKILL.md"), "mine");
  write(path.join(source, "CLAUDE.md"), "user memory");
  write(path.join(source, "keybindings.json"), "{}");
  write(path.join(source, "settings.json"), {
    enabledPlugins: { "mine@m": true },
  });
  write(path.join(source, "plugins", "installed_plugins.json"), {
    version: 2,
    plugins: { "mine@m": [{ installPath: "/user/mine" }] },
  });
  write(path.join(root, "dotfiles", "agents", "a.md"), "agent");
  fs.symlinkSync(
    path.join(root, "dotfiles", "agents"),
    path.join(source, "agents"),
  );
  fs.mkdirSync(path.join(source, "projects"));
  past(path.join(source, "CLAUDE.md"), 60);
  const before = snapshot(root);
  setSync(env, false);
  launch(env);
  // What Claude saves when things are added under cn.
  write(path.join(profile, "skills", "cn-only", "SKILL.md"), "cn");
  write(path.join(profile, "agents", "b.md"), "cn agent");
  fs.writeFileSync(path.join(profile, "CLAUDE.md"), "cn memory");
  write(path.join(profile, "plugins", "installed_plugins.json"), {
    version: 2,
    plugins: {
      "mine@m": [{ installPath: "/user/mine" }],
      "tool@m": [{ installPath: path.join(profile, "plugins", "tool") }],
    },
  });
  write(path.join(profile, "settings.json"), {
    enabledPlugins: { "mine@m": true, "tool@m": true },
  });
  for (let i = 0; i < 2; i++) launch(env);
  const after = snapshot(root);
  for (const [name, value] of Object.entries(before))
    expect(after[name]).toBe(value);
  expect(
    Object.keys(after).filter(
      (name) =>
        !(name in before) &&
        (name.startsWith("claude/") || name.startsWith("dotfiles/")),
    ),
  ).toStrictEqual([]);
  // A plugin installed under cn stays installed and enabled there.
  expect(
    Object.keys(
      readJson(path.join(profile, "plugins", "installed_plugins.json")).plugins,
    ).sort(),
  ).toStrictEqual(["mine@m", "tool@m"]);
  expect(
    readJson(path.join(profile, "settings.json")).enabledPlugins,
  ).toStrictEqual({ "tool@m": true, "mine@m": true });
});

test("with Claude sync off, a plugin installed later in the user's folder is added to cn's", () => {
  const { source, env, profile } = setup("cn-share-off-registry-");
  const registry = (dir: string) =>
    path.join(dir, "plugins", "installed_plugins.json");
  write(registry(source), { version: 2, plugins: { "a@m": [{ v: 1 }] } });
  setSync(env, false);
  launch(env);
  write(registry(profile), {
    version: 2,
    plugins: { "a@m": [{ v: 1 }], "cn@m": [{ v: 1 }] },
  });
  past(registry(profile), 60);
  write(registry(source), {
    version: 2,
    plugins: { "a@m": [{ v: 2 }], "b@m": [{ v: 1 }] },
  });
  launch(env);
  expect(readJson(registry(profile)).plugins).toStrictEqual({
    "a@m": [{ v: 2 }],
    "b@m": [{ v: 1 }],
    "cn@m": [{ v: 1 }],
  });
});

// Registries as plain claude saves them, with full paths into a plugins folder.
const registries = (plugins: string, marketplace: string) => ({
  "known_marketplaces.json": {
    [marketplace]: {
      source: { source: "github", repo: `a/${marketplace}` },
      installLocation: path.join(plugins, "marketplaces", marketplace),
    },
  },
  "installed_plugins.json": {
    version: 2,
    plugins: {
      [`tool@${marketplace}`]: [
        { installPath: path.join(plugins, "cache", marketplace, "tool") },
      ],
    },
  },
});
const writeRegistries = (plugins: string, marketplace: string) => {
  const files = registries(plugins, marketplace);
  write(
    path.join(plugins, "known_marketplaces.json"),
    files["known_marketplaces.json"],
  );
  write(
    path.join(plugins, "installed_plugins.json"),
    files["installed_plugins.json"],
  );
};

test.each([
  ["a fresh profile", false],
  ["a profile that had Claude sync on", true],
])(
  "with Claude sync off, cn's plugin registries point into its own folder (%s)",
  (_, wasOn) => {
    const { source, env, profile } = setup("cn-share-off-paths-");
    writeRegistries(path.join(source, "plugins"), "official");
    setSync(env, wasOn);
    launch(env);
    const before = snapshot(source);
    setSync(env, false);
    launch(env);
    const plugins = path.join(profile, "plugins");
    const expected = registries(plugins, "official");
    expect(
      readJson(path.join(plugins, "known_marketplaces.json")),
    ).toStrictEqual(expected["known_marketplaces.json"]);
    expect(
      readJson(path.join(plugins, "installed_plugins.json")),
    ).toStrictEqual(expected["installed_plugins.json"]);
    expect(snapshot(source)).toStrictEqual(before);
  },
);

test("with Claude sync off, a marketplace added later in the user's folder points into cn's", () => {
  const { source, env, profile } = setup("cn-share-off-paths-later-");
  const userPlugins = path.join(source, "plugins");
  writeRegistries(userPlugins, "official");
  setSync(env, false);
  launch(env);
  const plugins = path.join(profile, "plugins");
  past(path.join(plugins, "known_marketplaces.json"), 60);
  past(path.join(plugins, "installed_plugins.json"), 60);
  const later = registries(userPlugins, "later");
  write(path.join(userPlugins, "known_marketplaces.json"), {
    ...registries(userPlugins, "official")["known_marketplaces.json"],
    ...later["known_marketplaces.json"],
  });
  write(path.join(userPlugins, "installed_plugins.json"), {
    version: 2,
    plugins: {
      ...registries(userPlugins, "official")["installed_plugins.json"].plugins,
      ...later["installed_plugins.json"].plugins,
    },
  });
  const before = snapshot(source);
  launch(env);
  const official = registries(plugins, "official");
  const added = registries(plugins, "later");
  expect(readJson(path.join(plugins, "known_marketplaces.json"))).toStrictEqual(
    {
      ...official["known_marketplaces.json"],
      ...added["known_marketplaces.json"],
    },
  );
  expect(
    readJson(path.join(plugins, "installed_plugins.json")).plugins,
  ).toStrictEqual({
    ...official["installed_plugins.json"].plugins,
    ...added["installed_plugins.json"].plugins,
  });
  expect(snapshot(source)).toStrictEqual(before);
});

test("turning Claude sync back on points the user's registries at their own folder", () => {
  const { source, env, profile } = setup("cn-share-off-on-paths-");
  writeRegistries(path.join(source, "plugins"), "official");
  setSync(env, false);
  launch(env);
  writeRegistries(path.join(profile, "plugins"), "cn");
  setSync(env, true);
  launch(env);
  const plugins = path.join(source, "plugins");
  const official = registries(plugins, "official");
  const cn = registries(plugins, "cn");
  expect(readJson(path.join(plugins, "known_marketplaces.json"))).toStrictEqual(
    {
      ...official["known_marketplaces.json"],
      ...cn["known_marketplaces.json"],
    },
  );
  expect(
    readJson(path.join(plugins, "installed_plugins.json")).plugins,
  ).toStrictEqual({
    ...official["installed_plugins.json"].plugins,
    ...cn["installed_plugins.json"].plugins,
  });
});

test("Claude sync is on by default", () => {
  const { env, profile } = setup("cn-share-default-");
  launch(env);
  expect(fs.lstatSync(path.join(profile, "CLAUDE.md")).isSymbolicLink()).toBe(
    true,
  );
});

const settingsFiles = (source: string, profile: string) => ({
  user: path.join(source, "settings.json"),
  cn: path.join(profile, "settings.json"),
});

test("settings changed on either side reach the other, entry by entry", () => {
  const { source, env, profile } = setup("cn-settings-both-");
  const { user, cn } = settingsFiles(source, profile);
  write(user, {
    theme: "dark",
    enabledPlugins: { "a@m": true, "b@m": true },
    permissions: { allow: ["Bash(ls)"] },
    env: { MY_FLAG: "1" },
    statusLine: { type: "command", command: "mine" },
  });
  const session = prepareClaudeProfile(env);
  // What Claude saves when a plugin is enabled and a rule added under cn.
  write(cn, {
    ...readJson(cn),
    enabledPlugins: { "a@m": true, "b@m": true, "c@m": true },
    permissions: { allow: ["Bash(ls)", "Bash(git status)"] },
  });
  // Meanwhile, in plain claude: a plugin turned off and an env value added.
  write(user, {
    ...readJson(user),
    enabledPlugins: { "a@m": false, "b@m": true },
    env: { MY_FLAG: "1", OTHER: "2" },
  });
  session.cleanup();
  const expected = {
    theme: "dark",
    enabledPlugins: { "a@m": false, "b@m": true, "c@m": true },
    permissions: { allow: ["Bash(ls)", "Bash(git status)"] },
    env: { MY_FLAG: "1", OTHER: "2" },
    statusLine: { type: "command", command: "mine" },
  };
  expect(readJson(user)).toStrictEqual(expected);
  expect(readJson(cn)).toStrictEqual(expected);
  // A later change in plain claude, including a deletion, reaches cn's copy.
  write(user, { ...expected, enabledPlugins: { "b@m": true, "c@m": false } });
  launch(env);
  expect(readJson(cn).enabledPlugins).toStrictEqual({
    "b@m": true,
    "c@m": false,
  });
});

test("a setting changed on both sides keeps the user's", () => {
  const { source, env, profile } = setup("cn-settings-conflict-");
  const { user, cn } = settingsFiles(source, profile);
  write(user, { theme: "dark", enabledPlugins: { "a@m": true } });
  launch(env);
  write(cn, { theme: "light", enabledPlugins: { "a@m": false } });
  write(user, { theme: "daltonized", enabledPlugins: {} });
  launch(env);
  const expected = { theme: "daltonized", enabledPlugins: {} };
  expect(readJson(user)).toStrictEqual(expected);
  expect(readJson(cn)).toStrictEqual(expected);
});

test("cn's model and connection settings never reach the user's file", () => {
  const { source, env, profile } = setup("cn-settings-own-");
  const { user, cn } = settingsFiles(source, profile);
  const mine = {
    model: "opus",
    apiKeyHelper: "my-helper",
    env: { ANTHROPIC_BASE_URL: "https://mine", KEEP: "1" },
    unrelated: { nested: [1, 2] },
  };
  write(user, mine);
  const before = read(user);
  launch(env);
  // What /model and Claude save under cn, plus cn's own plugin entry.
  write(cn, {
    ...readJson(cn),
    model: "deepseek-v4",
    availableModels: ["x"],
    modelPicker: { options: [] },
    apiKeyHelper: "printenv CN_CLAUDE_KEY",
    enabledPlugins: { "cn-context@concentrate-cn": true },
    extraKnownMarketplaces: { "concentrate-cn": { source: {} } },
    env: {
      KEEP: "1",
      ANTHROPIC_MODEL: "deepseek-v4",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_AUTO_MODE_MODEL: "deepseek-v4",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      CN_CLAUDE_KEY: "secret",
    },
  });
  launch(env);
  expect(read(user)).toBe(before);
  // The user's own connection settings are not copied into cn's either.
  const copy = readJson(cn);
  expect(copy.model).toBe("deepseek-v4");
  expect(copy.apiKeyHelper).toBe("printenv CN_CLAUDE_KEY");
  expect(copy.env.ANTHROPIC_BASE_URL).toBeUndefined();
  expect(copy.unrelated).toStrictEqual({ nested: [1, 2] });
});

test("the user's settings are backed up before cn changes them", () => {
  const { source, env, profile, backups } = setup("cn-settings-backup-");
  const { user, cn } = settingsFiles(source, profile);
  write(user, { theme: "dark" });
  const before = read(user);
  launch(env);
  expect(fs.existsSync(backups)).toBe(false); // nothing changed yet
  write(cn, { theme: "dark", enabledPlugins: { "c@m": true } });
  launch(env);
  expect(readJson(user).enabledPlugins).toStrictEqual({ "c@m": true });
  const saved = fs.readdirSync(backups);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatch(/^settings\.json\./);
  expect(read(path.join(backups, saved[0] ?? ""))).toBe(before);
});

test("a user settings file that cannot be read is left alone", () => {
  const { source, env, profile } = setup("cn-settings-damaged-");
  const { user, cn } = settingsFiles(source, profile);
  write(user, { theme: "dark" });
  launch(env);
  write(user, "{ not json");
  write(cn, { theme: "dark", enabledPlugins: { "c@m": true } });
  const errors: string[] = [];
  const original = console.error;
  console.error = (message: string) => errors.push(message);
  try {
    launch(env);
  } finally {
    console.error = original;
  }
  expect(read(user)).toBe("{ not json");
  expect(readJson(cn).enabledPlugins).toStrictEqual({ "c@m": true });
  expect(errors).toHaveLength(1);
});

test("with Claude sync off, cn's settings changes stay in its copy until sync is turned on", () => {
  const { source, env, profile } = setup("cn-settings-off-on-");
  const { user, cn } = settingsFiles(source, profile);
  write(user, { theme: "dark", enabledPlugins: { "a@m": true } });
  setSync(env, false);
  launch(env);
  write(cn, { theme: "dark", enabledPlugins: { "a@m": true, "c@m": true } });
  write(user, { theme: "light", enabledPlugins: { "a@m": true } });
  launch(env);
  expect(read(user)).toBe(
    JSON.stringify({ theme: "light", enabledPlugins: { "a@m": true } }),
  );
  expect(readJson(cn)).toStrictEqual({
    theme: "light",
    enabledPlugins: { "a@m": true, "c@m": true },
  });
  setSync(env, true);
  launch(env);
  expect(readJson(user)).toStrictEqual({
    theme: "light",
    enabledPlugins: { "a@m": true, "c@m": true },
  });
});

test("plugins enabled under an older cn reach the user's settings", () => {
  const { source, env, profile, root } = setup("cn-settings-legacy-");
  const { user, cn } = settingsFiles(source, profile);
  // What an older cn left: its copy, and a record of the user's plugins.
  write(user, {
    theme: "light",
    enabledPlugins: { "frontend-design@official": true },
  });
  write(cn, {
    theme: "dark",
    model: "deepseek-v4",
    enabledPlugins: {
      "code-review@official": true,
      "frontend-design@official": true,
    },
  });
  write(path.join(root, "cn", "claude-user-settings.json"), {
    "settings.json": {
      enabledPlugins: ["frontend-design@official"],
      extraKnownMarketplaces: [],
    },
  });
  launch(env);
  // The user's newer theme wins; cn's plugin is added.
  expect(readJson(user)).toStrictEqual({
    theme: "light",
    enabledPlugins: {
      "frontend-design@official": true,
      "code-review@official": true,
    },
  });
  expect(readJson(cn)).toStrictEqual({
    theme: "light",
    model: "deepseek-v4",
    enabledPlugins: {
      "code-review@official": true,
      "frontend-design@official": true,
    },
  });
});

test("with Claude sync off, a registry the user keeps in dotfiles is not written through", () => {
  const { root, source, env, profile } = setup("cn-share-off-paths-link-");
  const userPlugins = path.join(source, "plugins");
  writeRegistries(userPlugins, "official");
  const dotfile = path.join(root, "dotfiles", "known_marketplaces.json");
  write(
    dotfile,
    registries(userPlugins, "official")["known_marketplaces.json"],
  );
  fs.rmSync(path.join(userPlugins, "known_marketplaces.json"));
  fs.symlinkSync(dotfile, path.join(userPlugins, "known_marketplaces.json"));
  const before = read(dotfile);
  setSync(env, false);
  launch(env);
  const copy = path.join(profile, "plugins", "known_marketplaces.json");
  expect(read(dotfile)).toBe(before);
  expect(fs.lstatSync(copy).isSymbolicLink()).toBe(false);
  expect(readJson(copy)).toStrictEqual(
    registries(path.join(profile, "plugins"), "official")[
      "known_marketplaces.json"
    ],
  );
});
