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
  // Settings are never written back to the user's file.
  expect(readJson(path.join(source, "settings.json"))).toStrictEqual({
    model: "opus",
    enabledPlugins: { "mine@official": true },
  });
  launch(env);
  const settings = readJson(path.join(profile, "settings.json"));
  expect(settings.model).toBe("opus");
  expect(settings.enabledPlugins).toStrictEqual({
    "tool@m": true,
    "mine@official": true,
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

test("Claude sync is on by default", () => {
  const { env, profile } = setup("cn-share-default-");
  launch(env);
  expect(fs.lstatSync(path.join(profile, "CLAUDE.md")).isSymbolicLink()).toBe(
    true,
  );
});
