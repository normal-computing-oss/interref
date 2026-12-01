import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { extractHeadings } from "../src/markdown.js";
import { Repo } from "../src/repo.js";
import { stampLines, stampOf } from "../src/stamp.js";
import { DEFAULT_PROTOCOLS } from "../src/syntax.js";
import { makeRepo } from "./fixture.js";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 8);

describe("stamps", () => {
  const stamp = (text: string, slug?: string, path = "docs/spec.md"): string | undefined =>
    stampOf(stampLines(path, text), extractHeadings(text), slug);
  const spec = "# Spec\n\n## Tokens\n\nA token lasts 15 minutes.\n\n### Renewal\n\nA renewal takes 2 seconds.\n\n## Sessions\n\nA session ends after 8 hours.\n";

  it("hashes a section with its subsections, without line ends, trailing spaces, blank lines and comments with a ref", () => {
    const expected = sha("## Tokens\nA token lasts 15 minutes.\n### Renewal\nA renewal takes 2 seconds.");
    assert.equal(stamp(spec, "tokens"), expected);
    const edited = spec
      .replace("A token lasts 15 minutes.", "A token lasts 15 minutes.  <!-- sync:/src/model.py -->\n\n<!--\niref:/src/b.py\n-->")
      .replace("A renewal takes", "A renewal <!-- iref:/src/c.py@3f9a1c2e --> takes")
      .replaceAll("\n", "\r\n");
    assert.equal(stamp(`\uFEFF${edited}`, "tokens"), expected);
    assert.equal(stamp(spec.replaceAll("\n", "\r")), stamp(spec));
    const changed = spec.replace("2 seconds", "3 seconds");
    assert.notEqual(stamp(changed, "tokens"), expected);
    assert.notEqual(stamp(changed), stamp(spec));
    assert.equal(stamp(changed, "sessions"), stamp(spec, "sessions"));
    assert.equal(stamp(spec, "nothing"), undefined);
  });

  it("counts the comments that hold no ref, doc comments and docstrings too", () => {
    assert.notEqual(stamp(spec.replace("A token lasts 15 minutes.", "A token lasts 15 minutes. <!-- note -->"), "tokens"), stamp(spec, "tokens"));
    const model = '"""A token lasts 15 minutes."""\nTOKEN_MINUTES = 15  # sync:/docs/spec.md#tokens@3f9a1c2e\n';
    assert.equal(stamp(model, undefined, "src/model.py"), sha('"""A token lasts 15 minutes."""\nTOKEN_MINUTES = 15'));
    assert.notEqual(stamp(model.replace("15 minutes", "30 minutes"), undefined, "src/model.py"), stamp(model, undefined, "src/model.py"));
  });

  it("counts the other text of a comment that holds a ref, but not the ref and the spaces next to it", () => {
    const model = (docstring: string): string | undefined => stamp(`${docstring}\nTOKEN_MINUTES = 15\n`, undefined, "src/model.py");
    const plain = model('"""Tokens last 15 minutes."""');
    assert.equal(model('"""Tokens last 15 minutes. sync:/docs/spec.md#tokens@3f9a1c2e"""'), plain);
    assert.notEqual(model('"""Tokens last 30 minutes. sync:/docs/spec.md#tokens@3f9a1c2e"""'), plain);
    const note = spec.replace("A token lasts 15 minutes.", "A token lasts 15 minutes. <!-- TTL is configurable -->");
    assert.equal(stamp(note.replace("configurable -->", "configurable sync:/src/x.py -->"), "tokens"), stamp(note, "tokens"));
    assert.equal(stamp(note.replace("TTL is", "TTL iref:/src/x.py is"), "tokens"), stamp(note, "tokens"));
    assert.notEqual(stamp(note.replace("configurable", "fixed"), "tokens"), stamp(note, "tokens"));
  });

  it("ends the section of a setext heading at the text of the next heading of its level", () => {
    const setext = "Spec\n====\n\nTokens\n------\n\nA token lasts 15 minutes.\n\nSessions\n--------\n\nA session ends after 8 hours.\n";
    assert.equal(stamp(setext, "tokens"), sha("Tokens\n------\nA token lasts 15 minutes."));
    assert.equal(stamp(setext.replace("Sessions", "Logins"), "tokens"), sha("Tokens\n------\nA token lasts 15 minutes."));
    assert.equal(stamp(setext, "spec"), stamp(setext));
  });

  it("leaves out the stamps of the refs in the values of a YAML file, but not the refs", () => {
    const yaml = (ref: string): string[] => stampLines("model/limits.yaml", `tokens:\n  spec: ${ref}\n`, DEFAULT_PROTOCOLS, true);
    assert.deepEqual(yaml("sync:/docs/spec.md#tokens@3f9a1c2e"), yaml("sync:/docs/spec.md#tokens"));
    assert.notDeepEqual(yaml("sync:/docs/spec.md#sessions"), yaml("sync:/docs/spec.md#tokens"));
  });
});

describe("Repo.stamp", () => {
  let fixture: ReturnType<typeof makeRepo>;

  before(() => {
    fixture = makeRepo({
      ".interref.toml": 'yaml-values = ["model/**"]\n',
      "docs/spec.md": "# Spec\n\n## Tokens\n\nA token lasts 15 minutes.\n",
      "src/model.py": "TOKEN_MINUTES = 15\n",
      "lib/a@3f9a1c2e": "text\n",
      "model/a1.yaml": "path: iref:/lib/a@3f9a1c2e\n",
      "model/a2.yaml": "path: iref:/lib/a@00000000\n",
      "model/b1.yaml": "path: iref:/lib/b@3f9a1c2e\n",
      "model/b2.yaml": "path: iref:/lib/b@00000000\n",
    });
    symlinkSync("spec.md", join(fixture.root, "docs/current.md"));
  });
  after(() => fixture.dispose());

  it("counts the end of a path such as /lib/a@3f9a1c2e in a YAML value, but not a stamp", async () => {
    const repo = await Repo.open(fixture.root);
    assert.notEqual(repo.stamp("model/a1.yaml"), repo.stamp("model/a2.yaml"));
    assert.equal(repo.stamp("model/b1.yaml"), repo.stamp("model/b2.yaml"));
  });

  it("forgets the stamps and headings of a symlink when the file that it points to changes", async () => {
    const repo = await Repo.open(fixture.root);
    assert.equal(repo.stamp("docs/current.md", "tokens"), repo.stamp("docs/spec.md", "tokens"));
    assert.equal(repo.invalidate("docs/spec.md"), true);
    assert.equal(repo.invalidate("docs/spec.md"), false);
    assert.equal(repo.headings("docs/current.md").length, 2);
    assert.equal(repo.invalidate("docs/spec.md"), true);
  });

  it("caches the stamps of a file, and invalidate tells whether it forgot any", async () => {
    const repo = await Repo.open(fixture.root);
    assert.equal(repo.invalidate("docs/spec.md"), false);
    assert.equal(repo.stamp("docs/spec.md", "tokens"), sha("## Tokens\nA token lasts 15 minutes."));
    assert.equal(repo.invalidate("src/model.py"), false);
    assert.equal(repo.invalidate("docs/spec.md"), true);
    assert.equal(repo.invalidate("docs/spec.md"), false);
    assert.equal(repo.stamp("src/model.py"), sha("TOKEN_MINUTES = 15"));
    assert.equal(repo.invalidate(), true);
    assert.equal(repo.invalidate(), false);
  });
});
