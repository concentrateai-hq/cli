import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { errorCode, isRecord } from "../validation.js";

// What cn claude's profile shares with the user's own Claude setup through
// links, so anything installed or edited under cn is in the user's folder too.
export const SHARED_DIRS = [
  "plugins",
  "skills",
  "commands",
  "agents",
  "hooks",
  "rules",
  "output-styles",
  "workflows",
  "themes",
];
export const SHARED_FILES = ["CLAUDE.md", "keybindings.json"];

// Claude's plugin registries: the only files whose entries are merged.
const REGISTRIES = ["installed_plugins.json", "known_marketplaces.json"];

// Copies set aside are deleted at exit. A force-quit or crash leaves them, so
// launches also remove ones old enough that no other launch still uses them.
const STALE_AFTER = 60 * 60 * 1000;
const SCRATCH = /^\..+\.cn-[0-9a-f]{12}$/;

const lstat = (file: string) => {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
};
const isDirectory = (file: string) => {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
};
const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};

// Replaces a file of the user's in one step, keeping its mode. A link is
// followed, so dotfile setups keep pointing where they did.
export function writeAtomic(
  file: string,
  data: string | Buffer,
  fallbackMode = 0o644,
) {
  let target = file;
  if (lstat(file)?.isSymbolicLink())
    target = path.resolve(path.dirname(file), fs.readlinkSync(file));
  let mode = fallbackMode;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    // a new file
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.cn-${randomBytes(6).toString("hex")}`,
  );
  try {
    fs.writeFileSync(temporary, data, { mode, flag: "wx" });
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function fillMissing(
  to: Record<string, unknown>,
  from: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(from)) {
    if (!(key in to)) to[key] = value;
    else if (isRecord(to[key]) && isRecord(value)) fillMissing(to[key], value);
  }
}

// Adds what only an older cn's copy had. Nothing the user has is replaced:
// plugin registries gain only entries they lack, other files are left alone.
function mergeInto(from: string, to: string) {
  const stat = fs.lstatSync(from);
  if (!lstat(to)) {
    try {
      if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
      else if (stat.isDirectory())
        fs.cpSync(from, to, {
          recursive: true,
          verbatimSymlinks: true,
          force: false,
        });
      else if (stat.isFile())
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error; // another launch made it
    }
    return;
  }
  if (stat.isDirectory() && isDirectory(to)) {
    for (const name of fs.readdirSync(from))
      mergeInto(path.join(from, name), path.join(to, name));
    return;
  }
  if (!stat.isFile() || !REGISTRIES.includes(path.basename(to))) return;
  const mine = readJson(to);
  const theirs = readJson(from);
  if (!isRecord(mine) || !isRecord(theirs)) return;
  const before = JSON.stringify(mine);
  fillMissing(mine, theirs);
  if (JSON.stringify(mine) !== before)
    writeAtomic(to, JSON.stringify(mine, null, 2) + "\n");
}

export interface Sharing {
  directory: string;
  source: string;
  backups: string;
  scratch: (name: string) => string;
  old: string[];
}

export function backup(sharing: Sharing, name: string, file: string) {
  fs.mkdirSync(sharing.backups, { recursive: true, mode: 0o700 });
  fs.copyFileSync(
    file,
    path.join(
      sharing.backups,
      `${name}.${Date.now()}-${randomBytes(3).toString("hex")}`,
    ),
  );
}

// Claude or an editor may save a file by replacing it, which swaps the link
// for a real file. Whichever copy changed last becomes the user's file; the
// other is kept in cn's backups.
function carryFile(sharing: Sharing, name: string, copy: string) {
  const stat = fs.statSync(copy);
  if (!stat.isFile()) return;
  const theirs = fs.readFileSync(copy);
  const user = path.join(sharing.source, name);
  const mine = isDirectory(user) ? null : readOrNull(user);
  if (mine?.equals(theirs)) return;
  if (mine && fs.statSync(user).mtimeMs >= stat.mtimeMs) {
    backup(sharing, name, copy);
    return;
  }
  if (mine) backup(sharing, name, user);
  if (!isDirectory(user)) writeAtomic(user, theirs, stat.mode & 0o777);
}
const readOrNull = (file: string) => {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
};

// Points the profile's entry at the user's own. A real file or folder found
// there (an older cn's copy, or a file saved over the link) is carried into
// the user's setup first. Two launches may do this at once: each step is a
// rename, and whichever launch moves the copy aside is the one that carries it.
export function linkShared(sharing: Sharing, name: string) {
  const folder = SHARED_DIRS.includes(name);
  const link = path.join(sharing.directory, name);
  const target = path.join(sharing.source, name);
  if (folder && !isDirectory(target)) fs.mkdirSync(target, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    const stat = lstat(link);
    if (stat?.isSymbolicLink() && fs.readlinkSync(link) === target) return;
    if (stat && !stat.isSymbolicLink()) {
      const aside = sharing.scratch(name);
      let moved = true;
      try {
        fs.renameSync(link, aside);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
        moved = false; // another launch took it
      }
      if (moved) {
        sharing.old.push(aside);
        if (folder) mergeInto(aside, target);
        else carryFile(sharing, name, aside);
      }
    }
    const relink = sharing.scratch(`${name}-link`);
    fs.symlinkSync(target, relink);
    try {
      fs.renameSync(relink, link); // atomic, so a running session never loses it
      return;
    } catch (error) {
      fs.rmSync(relink, { force: true });
      // A folder appeared there in the meantime: set it aside and retry.
      if (
        attempt >= 3 ||
        !["EISDIR", "ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(
          String(errorCode(error)),
        )
      )
        throw error;
    }
  }
}

// Copies a file in one step, so another launch never sees half of it.
function copyAtomic(from: string, to: string) {
  const temporary = path.join(
    path.dirname(to),
    `.${path.basename(to)}.cn-${randomBytes(6).toString("hex")}`,
  );
  try {
    fs.copyFileSync(from, temporary);
    fs.renameSync(temporary, to);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

// Brings what the user's folder has into cn's own copy. What the copy lacks is
// added and what only the copy has is kept. For a file in both, the newer one
// wins; plugin registries keep the entries of both, the newer file's first.
// Only the copy is written to.
function addNewer(
  sharing: Sharing,
  from: string,
  to: string,
  name: string | null,
) {
  const theirs = fs.lstatSync(from);
  const mine = lstat(to);
  if (!mine) {
    try {
      if (theirs.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
      else if (theirs.isDirectory())
        fs.cpSync(from, to, {
          recursive: true,
          verbatimSymlinks: true,
          force: false,
        });
      else if (theirs.isFile()) copyAtomic(from, to);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error; // another launch made it
    }
    return;
  }
  if (theirs.isDirectory() && mine.isDirectory()) {
    for (const entry of fs.readdirSync(from))
      addNewer(sharing, path.join(from, entry), path.join(to, entry), null);
    return;
  }
  if (!theirs.isFile() || !mine.isFile()) return; // left as cn's copy has it
  if (REGISTRIES.includes(path.basename(to))) {
    const current = readJson(to);
    const other = readJson(from);
    if (isRecord(current) && isRecord(other)) {
      const [newer, older] =
        theirs.mtimeMs > mine.mtimeMs ? [other, current] : [current, other];
      fillMissing(newer, older);
      if (JSON.stringify(newer) !== JSON.stringify(current))
        writeAtomic(to, JSON.stringify(newer, null, 2) + "\n");
      return;
    }
  }
  if (theirs.mtimeMs <= mine.mtimeMs) return; // cn's copy changed since
  if (fs.readFileSync(from).equals(fs.readFileSync(to))) return;
  if (name) backup(sharing, name, to);
  copyAtomic(from, to);
}

// With sharing off, cn's profile keeps its own copy of the entry, updated
// from the user's at each launch. A link left by sharing is set aside first;
// removing it leaves the user's files alone. A linked folder in the user's
// setup (dotfiles) is copied from where it points.
export function copyShared(sharing: Sharing, name: string) {
  const to = path.join(sharing.directory, name);
  if (lstat(to)?.isSymbolicLink()) {
    const aside = sharing.scratch(name);
    try {
      fs.renameSync(to, aside);
      sharing.old.push(aside);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error; // another launch took it
    }
  }
  let from: string;
  try {
    from = fs.realpathSync(path.join(sharing.source, name));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return; // nothing of the user's to add
    throw error;
  }
  addNewer(sharing, from, to, SHARED_FILES.includes(name) ? name : null);
}

// Claude records where plugins live as full paths, and only trusts ones in its
// own folder. Rewrites paths into one setup's plugins to the other's, in `to`.
// A copy never writes through a link into the user's dotfiles.
export function fixPluginPaths(from: string, to: string, copy = false) {
  const prefixes = new Set([path.join(from, "plugins")]);
  try {
    prefixes.add(path.join(fs.realpathSync(from), "plugins"));
  } catch {
    // no such folder yet
  }
  const plugins = path.join(to, "plugins");
  const rewrite = (value: unknown): unknown => {
    if (typeof value === "string") {
      for (const prefix of prefixes)
        if (value === prefix || value.startsWith(prefix + path.sep))
          return plugins + value.slice(prefix.length);
      return value;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (isRecord(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, rewrite(inner)]),
      );
    return value;
  };
  for (const name of REGISTRIES) {
    const file = path.join(plugins, name);
    const data = readJson(file);
    if (data === undefined) continue;
    const fixed = JSON.stringify(rewrite(data), null, 2) + "\n";
    if (fixed === JSON.stringify(data, null, 2) + "\n") continue;
    if (copy && lstat(file)?.isSymbolicLink()) fs.rmSync(file);
    writeAtomic(file, fixed);
  }
}

export function removeStale(directory: string, now = Date.now()) {
  let names: string[] = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!SCRATCH.test(name)) continue;
    const file = path.join(directory, name);
    try {
      // A rename updates ctime, so a copy just set aside never looks old.
      const stat = fs.lstatSync(file);
      if (now - Math.max(stat.mtimeMs, stat.ctimeMs) > STALE_AFTER)
        fs.rmSync(file, { recursive: true, force: true });
    } catch {
      // gone already, or not ours to remove
    }
  }
}
