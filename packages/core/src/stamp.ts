/**
 * Stamps. A ref can end in `@` and 8 hex digits, for example `#tokens@3f9a1c2e`: the start of the
 * SHA-256 of its target's text when someone last checked the ref. When the target changes, the stamp
 * no longer matches, and `check` reports the ref.
 */

import { createHash } from "node:crypto";
import { commentSpans, findRefs, type Span } from "./comments.js";
import type { Heading } from "./markdown.js";
import type { Repo } from "./repo.js";
import { resolveTarget } from "./resolve.js";
import { DEFAULT_PROTOCOLS, scanRefs, type RefMatch } from "./syntax.js";

/** The spaces after a removed comment or ref. */
const SPACES = /[ \t]*/uy;

/** A letter or a digit. A comment that has none besides its refs holds only refs. */
const WORD = /[\p{L}\p{N}]/u;

/**
 * The ref without its stamp when the repo has its path as written, `@` and all, such as
 * `/lib/v@1a2b3c4d`: in the file list, or on disk only, as a file that git ignores.
 */
export function literalPath(repo: Repo, source: string, match: RefMatch): RefMatch {
  if (match.stamp === undefined || match.fragment !== undefined) return match;
  const path = `${match.path}@${match.stamp}`;
  const resolved = resolveTarget(source, path, match.protocol);
  if (!resolved.ok || (repo.kind(resolved.value.path) ?? repo.kindOnDisk(resolved.value.path)) === undefined) return match;
  return { ...match, path, stamp: undefined };
}

/**
 * The lines of a file that its stamps cover. A comment that holds only refs does not count. In
 * another comment, its refs do not count. Neither do the spaces after a removed comment or ref, or
 * the spaces before it when none follow, so that `a <!-- ref --> b` reads `a b` and `text ref"""`
 * reads `text"""`. The other text of comments counts, doc comments and docstrings too. With `values`
 * (a YAML file that the config names in `yaml-values`), a ref in a value counts, but its stamp does
 * not; `read` tells a stamp from the end of a path such as `/lib/v@1a2b3c4d` (see `literalPath`). A
 * removed span keeps its line breaks, so each line keeps its number. A byte order mark, line ends
 * (also a lone `\r`) and trailing spaces do not count.
 */
export function stampLines(
  path: string,
  text: string,
  protocols: readonly string[] = DEFAULT_PROTOCOLS,
  values = false,
  read: (ref: RefMatch) => RefMatch = (ref) => ref,
): string[] {
  const removed: Span[] = [];
  // Removes a span and the spaces after it, or the spaces before it when none follow.
  const remove = (start: number, end: number): void => {
    SPACES.lastIndex = end;
    const after = SPACES.exec(text)?.[0].length ?? 0;
    let first = start;
    if (after === 0) while (first > 0 && (text[first - 1] === " " || text[first - 1] === "\t")) first--;
    removed.push({ start: first, end: end + after });
  };
  for (const comment of commentSpans(path, text) ?? []) {
    const body = text.slice(comment.start, comment.end);
    const refs = scanRefs(body, protocols);
    if (refs.length === 0) continue;
    const rest = refs.reduceRight((kept, ref) => kept.slice(0, ref.start) + kept.slice(ref.end), body);
    if (!WORD.test(rest)) remove(comment.start, comment.end);
    else for (const ref of refs) remove(comment.start + ref.start, comment.start + ref.end);
  }
  if (values) {
    for (const ref of findRefs(path, text, protocols, true)) {
      const stamp = ref.stamp === undefined ? undefined : read(ref).stamp;
      if (stamp !== undefined) removed.push({ start: ref.end - stamp.length - 1, end: ref.end });
    }
  }
  let kept = "";
  let at = 0;
  for (const span of removed.sort((a, b) => a.start - b.start)) {
    if (span.end <= at) continue;
    const start = Math.max(span.start, at);
    kept += text.slice(at, start) + text.slice(start, span.end).replace(/[^\r\n]+/gu, "");
    at = span.end;
  }
  kept += text.slice(at);
  // Each line of the file, with the lines that a lone `\r` makes joined by `\n` and blank ones dropped.
  return kept
    .replace(/^﻿/u, "")
    .split("\n")
    .map((line) =>
      line
        .split("\r")
        .map((part) => part.trimEnd())
        .filter((part) => part !== "")
        .join("\n"),
    );
}

/**
 * The lines of the section under the heading `slug`, from `first` up to `last` (not included, and
 * 0-based): the heading and its subsections, up to the next heading of the same or a higher level.
 * Without a slug, the whole file. Undefined when no heading has the slug.
 */
export function sectionLines(headings: readonly Heading[], slug?: string): { first: number; last: number } | undefined {
  if (slug === undefined) return { first: 0, last: Number.POSITIVE_INFINITY };
  const index = headings.findIndex((heading) => heading.slug === slug);
  const heading = headings[index];
  if (heading === undefined) return undefined;
  const next = headings.slice(index + 1).find((candidate) => candidate.level <= heading.level);
  return { first: heading.line - 1, last: next === undefined ? Number.POSITIVE_INFINITY : next.line - 1 };
}

/**
 * The stamp of a file from its `stampLines`, or of its section under the heading `slug` (see
 * `sectionLines`). Blank lines do not count, so with `stampLines`, adding a ref to the text does not
 * change its stamp. Undefined when no heading has the slug.
 */
export function stampOf(lines: readonly string[], headings: readonly Heading[] = [], slug?: string): string | undefined {
  const section = sectionLines(headings, slug);
  if (section === undefined) return undefined;
  const kept = lines.slice(section.first, section.last).filter((line) => line !== "");
  return createHash("sha256").update(kept.join("\n")).digest("hex").slice(0, 8);
}
