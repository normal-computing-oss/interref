/**
 * Finds the refs in YAML values. In the YAML files that the config names in `yaml-values`, a value
 * can also be a ref, if the whole value is one ref. To know where each value starts and ends, the
 * `yaml` parser reads the file: a value can be on the line under its key, come after an anchor or a
 * tag, or be an item of a `[...]` list that goes across lines.
 */

import { parseAllDocuments, Scalar, visit } from "yaml";
import type { Span } from "./comments.js";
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
 * Returns where the plain and quoted scalars of a YAML text are written, keys too, since a ref that
 * is still being typed, such as `- sync:`, reads as a key.
 */
export function yamlScalarSpans(text: string): Span[] {
  return yamlScalars(text).map(({ start, end }) => ({ start, end }));
}
