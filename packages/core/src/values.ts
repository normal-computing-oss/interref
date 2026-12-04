/**
 * Finds the refs in YAML values. In the YAML files that the config names in `yaml-values`, a value
 * can also be a ref, if the whole value is one ref. To know where each value starts and ends, the
 * `yaml` parser reads the file: a value can be on the line under its key, come after an anchor or a
 * tag, or be an item of a `[...]` list that goes across lines.
 */

import { parseAllDocuments, Scalar, visit } from "yaml";
import { scanRefs, type RefMatch } from "./syntax.js";

interface YamlScalar {
  /** Where the scalar is written, with its quotes. */
  readonly start: number;
  readonly end: number;
  /** The scalar is in quotes. */
  readonly quoted: boolean;
  /** The scalar is the key of a pair, not a value. */
  readonly key: boolean;
  readonly value: unknown;
}

/**
 * Returns the plain and quoted scalars of every document in `text`, keys too. A block scalar (`|` or
 * `>`) is not one of them. A file that is not valid YAML still has the scalars that the parser can
 * read.
 */
function yamlScalars(text: string): YamlScalar[] {
  const scalars: YamlScalar[] = [];
  for (const document of parseAllDocuments(text)) {
    visit(document, {
      Scalar(key, node) {
        const quoted = node.type === Scalar.QUOTE_DOUBLE || node.type === Scalar.QUOTE_SINGLE;
        if (node.range == null || (!quoted && node.type !== Scalar.PLAIN)) return;
        scalars.push({ start: node.range[0], end: node.range[1], quoted, key: key === "key", value: node.value });
      },
    });
  }
  return scalars.sort((a, b) => a.start - b.start);
}

/**
 * Returns the refs of a YAML text that are the whole value of a scalar, plain or in quotes. The key
 * of a pair is not a value. The text of the value must be the value itself, so a value with an
 * escape or that goes on in the next line is not a ref.
 */
export function yamlValueRefs(text: string, protocols: readonly string[]): RefMatch[] {
  const refs: RefMatch[] = [];
  for (const scalar of yamlScalars(text)) {
    if (scalar.key || typeof scalar.value !== "string") continue;
    const quote = scalar.quoted ? 1 : 0;
    // A quoted scalar with no closing quote is not a value: the parser still drops its last
    // character, as if it were the quote.
    if (scalar.quoted && (scalar.end - scalar.start < 2 || text[scalar.end - 1] !== text[scalar.start])) continue;
    const start = scalar.start + quote;
    if (text.slice(start, scalar.end - quote) !== scalar.value) continue;
    const found = scanRefs(scalar.value, protocols);
    const ref = found[0];
    if (found.length !== 1 || ref === undefined || ref.start !== 0 || ref.end !== scalar.value.length) continue;
    refs.push({ ...ref, start, end: start + ref.end });
  }
  return refs;
}

/**
 * Returns where the text of the last scalar that starts at or before `offset` starts, after its
 * quote, if that scalar starts on the line of `offset`. Keys count too, since a ref that is still
 * being typed, such as `- sync:`, reads as a key. The VS Code completion offers paths only for a ref
 * that starts there, because only a ref that is the whole value counts.
 */
export function yamlValueStartAt(text: string, offset: number): number | undefined {
  let found: number | undefined;
  for (const scalar of yamlScalars(text)) {
    const start = scalar.start + (scalar.quoted ? 1 : 0);
    if (start > offset) break;
    // Skip the empty value that the parser adds after a key, as after `- sync:`.
    if (scalar.end > scalar.start) found = start;
  }
  if (found === undefined || /[\r\n]/u.test(text.slice(found, offset))) return undefined;
  return found;
}
