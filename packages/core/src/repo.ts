/** A snapshot of one git repo: which paths exist, which are tracked, their headings and stamps. */

import { execFile } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_CONFIG, excluder, globToRegExp, loadConfig, type Config } from "./config.js";
import { extractHeadings, isMarkdownPath, type Heading } from "./markdown.js";
import { literalPath, stampLines, stampOf } from "./stamp.js";
import type { RefMatch } from "./syntax.js";

const run = promisify(execFile);

/** Reads text by absolute path. The VS Code extension returns unsaved editor text here. */
export type TextReader = (absolutePath: string) => string | undefined;

export type EntryKind = "file" | "directory";

/** Bytes looked at for a NUL when deciding that a file is binary. */
const BINARY_PROBE = 8192;

export const readTextFromDisk: TextReader = (absolutePath) => {
  try {
    const bytes = readFileSync(absolutePath);
    return bytes.subarray(0, BINARY_PROBE).includes(0) ? undefined : bytes.toString("utf8");
  } catch {
    return undefined;
  }
};

export class GitError extends Error {}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" });
    return stdout;
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new GitError(`git ${args.join(" ")} failed in ${cwd}: ${reason}`);
  }
}

/** The top level of the repo that contains `path` (a file or a directory). */
export async function findRepoRoot(path: string): Promise<string> {
  let directory = path;
  try {
    if (!statSync(path).isDirectory()) directory = dirname(path);
  } catch {
    directory = dirname(path);
  }
  return realpathSync((await git(directory, ["rev-parse", "--show-toplevel"])).trim());
}

const splitNul = (output: string): string[] =>
  output
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.normalize("NFC"));

export class Repo {
  private readonly fileSet: ReadonlySet<string>;
  private readonly trackedSet: ReadonlySet<string>;
  private readonly directorySet = new Set<string>([""]);
  private readonly trackedDirectories = new Set<string>([""]);
  private readonly byLowerCase = new Map<string, string[]>();
  private readonly children = new Map<string, Map<string, EntryKind>>();
  private readonly headingCache = new Map<string, readonly Heading[]>();
  /** By path: the lines that stamps cover (undefined when the file is not text), and the stamps by slug. */
  private readonly stampCache = new Map<string, { lines?: readonly string[]; stamps: Map<string, string | undefined> }>();
  /** By the real path of a file, the cached paths that are symlinks to it, so that `invalidate` forgets them too. */
  private readonly linksTo = new Map<string, Set<string>>();
  private readonly excluded: (path: string) => boolean;
  private readonly yamlValues: readonly RegExp[];

  /**
   * @param root absolute path of the repo top level
   * @param tracked paths in the git index
   * @param untracked untracked paths that are not ignored
   */
  constructor(
    readonly root: string,
    tracked: readonly string[],
    untracked: readonly string[],
    private readonly readText: TextReader = readTextFromDisk,
    readonly config: Config = DEFAULT_CONFIG,
  ) {
    this.excluded = excluder(config);
    this.yamlValues = config.yamlValues.map(globToRegExp);
    this.trackedSet = new Set(tracked);
    this.fileSet = new Set([...tracked, ...untracked]);
    for (const file of this.fileSet) {
      this.addLowerCase(file);
      const isTracked = this.trackedSet.has(file);
      let child = file;
      let kind: EntryKind = "file";
      for (;;) {
        const slash = child.lastIndexOf("/");
        const parent = slash < 0 ? "" : child.slice(0, slash);
        let entries = this.children.get(parent);
        if (entries === undefined) {
          entries = new Map();
          this.children.set(parent, entries);
        }
        entries.set(child.slice(slash + 1), kind);
        if (isTracked) this.trackedDirectories.add(parent);
        if (parent === "") break;
        if (!this.directorySet.has(parent)) {
          this.directorySet.add(parent);
          this.addLowerCase(parent);
        }
        child = parent;
        kind = "directory";
      }
    }
  }

  /**
   * Lists the files of the repo that contains `path`, with `git ls-files`, and reads the config file.
   * Throws `ConfigError` when the config file is malformed, or when there is more than one.
   */
  static async open(path: string, readText: TextReader = readTextFromDisk): Promise<Repo> {
    const root = await findRepoRoot(path);
    const [tracked, deleted, untracked] = await Promise.all([
      git(root, ["ls-files", "-z", "--cached"]),
      git(root, ["ls-files", "-z", "--deleted"]),
      git(root, ["ls-files", "-z", "--others", "--exclude-standard"]),
    ]);
    // A file moved or deleted without git stays in the index until it is staged, but it is gone.
    // --deleted skips sparse-checkout files, so they still resolve.
    const gone = new Set(splitNul(deleted));
    const present = splitNul(tracked).filter((path) => !gone.has(path));
    return new Repo(root, present, splitNul(untracked), readText, loadConfig(root, readText));
  }

  /** Whether the config excludes `path` from scanning. */
  isExcluded(path: string): boolean {
    return this.excluded(path);
  }

  /**
   * Returns whether the config names `path` in `yaml-values`. If it does, a YAML value in that file
   * can be a ref, if the whole value is one ref.
   */
  readsYamlValues(path: string): boolean {
    return this.yamlValues.some((pattern) => pattern.test(path));
  }

  private addLowerCase(path: string): void {
    const key = path.toLowerCase();
    const list = this.byLowerCase.get(key);
    if (list === undefined) this.byLowerCase.set(key, [path]);
    else list.push(path);
  }

  /** All files: tracked, plus untracked files that are not ignored. */
  get files(): ReadonlySet<string> {
    return this.fileSet;
  }

  /** Whether `path` names a file or directory in the file list. Matching is case-sensitive. */
  kind(path: string): EntryKind | undefined {
    if (this.fileSet.has(path)) return "file";
    if (this.directorySet.has(path)) return "directory";
    return undefined;
  }

  /** Whether git tracks `path` (for a directory: at least one file in it). */
  isTracked(path: string): boolean {
    return this.trackedSet.has(path) || this.trackedDirectories.has(path);
  }

  /** Listed paths that differ from `path` only in case. */
  caseVariants(path: string): readonly string[] {
    return (this.byLowerCase.get(path.toLowerCase()) ?? []).filter((candidate) => candidate !== path);
  }

  /** The entries directly in `directory`, for completion. */
  list(directory: string): ReadonlyMap<string, EntryKind> {
    return this.children.get(directory) ?? new Map<string, EntryKind>();
  }

  /**
   * Looks for `path` on disk with exact case, for targets that git ignores. A case-insensitive
   * file system would accept a wrong case, so each segment is compared with `readdir`.
   */
  kindOnDisk(path: string): EntryKind | undefined {
    if (path === "") return "directory";
    let directory = this.root;
    for (const segment of path.split("/")) {
      try {
        if (!readdirSync(directory).some((name) => name.normalize("NFC") === segment)) return undefined;
      } catch {
        return undefined;
      }
      directory = join(directory, segment);
    }
    try {
      return statSync(directory).isDirectory() ? "directory" : "file";
    } catch {
      return undefined;
    }
  }

  absolute(path: string): string {
    return path === "" ? this.root : join(this.root, ...path.split("/"));
  }

  /** The repo-relative path of an absolute path, or undefined when it is outside the repo. */
  relative(absolutePath: string): string | undefined {
    let real = absolutePath;
    try {
      real = realpathSync(absolutePath);
    } catch {
      // A path that does not exist yet keeps its spelling.
    }
    const rel = relative(this.root, real);
    if (rel.startsWith("..") || isAbsolute(rel)) return undefined;
    return rel.split(sep).join("/").normalize("NFC");
  }

  text(path: string): string | undefined {
    return this.readText(this.absolute(path));
  }

  /** Notes the real path of a path that is about to be cached, when it is a symlink. */
  private noteLink(path: string): void {
    const real = this.relative(this.absolute(path));
    if (real === undefined || real === path) return;
    const links = this.linksTo.get(real) ?? new Set<string>();
    links.add(path);
    this.linksTo.set(real, links);
  }

  /** The headings of a Markdown file, cached until `invalidate`. Other files have none. */
  headings(path: string): readonly Heading[] {
    if (!isMarkdownPath(path)) return [];
    let headings = this.headingCache.get(path);
    if (headings === undefined) {
      const text = this.text(path);
      headings = text === undefined ? [] : extractHeadings(text);
      this.noteLink(path);
      this.headingCache.set(path, headings);
    }
    return headings;
  }

  /**
   * The stamp of a file, or of its section under the heading `slug`, cached until `invalidate`.
   * Stamps, refs in comments and the comments that hold only refs do not count (see `stampLines`).
   * Undefined for a file that is binary or cannot be read, or when no heading has the slug.
   */
  stamp(path: string, slug?: string): string | undefined {
    let cached = this.stampCache.get(path);
    if (cached === undefined) {
      cached = { stamps: new Map() };
      const text = this.text(path);
      if (text !== undefined) {
        const read = (ref: RefMatch): RefMatch => literalPath(this, path, ref);
        cached.lines = stampLines(path, text, this.config.protocols, this.readsYamlValues(path), read);
      }
      this.noteLink(path);
      this.stampCache.set(path, cached);
    }
    const key = slug === undefined ? "" : `#${slug}`;
    if (!cached.stamps.has(key)) {
      cached.stamps.set(key, cached.lines === undefined ? undefined : stampOf(cached.lines, this.headings(path), slug));
    }
    return cached.stamps.get(key);
  }

  /**
   * Forgets cached headings and stamps for one path, and for the symlinks to it, or for all paths.
   * Returns whether it forgot any, that is whether a ref that was checked may now resolve differently.
   */
  invalidate(path?: string): boolean {
    if (path === undefined) {
      const cached = this.headingCache.size > 0 || this.stampCache.size > 0;
      this.headingCache.clear();
      this.stampCache.clear();
      this.linksTo.clear();
      return cached;
    }
    let forgot = false;
    for (const each of [path, ...(this.linksTo.get(path) ?? [])]) {
      if (this.headingCache.delete(each)) forgot = true;
      if (this.stampCache.delete(each)) forgot = true;
    }
    return forgot;
  }
}
