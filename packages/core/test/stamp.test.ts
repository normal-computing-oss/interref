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
  const stamp = (text: string, path = "docs/spec.md"): string => stampOf(stampLines(path, text));
  const spec = "# Spec\n\n## Tokens\n\nA token lasts 15 minutes.\n\n## Sessions\n\nA session ends after 8 hours.\n";

  it("hashes the whole file, without line ends, trailing spaces, blank lines and comments with a ref", () => {
    const expected = sha("# Spec\n## Tokens\nA token lasts 15 minutes.\n## Sessions\nA session ends after 8 hours.");
    assert.equal(stamp(spec), expected);
    const edited = spec
      .replace("A token lasts 15 minutes.", "A token lasts 15 minutes.  <!-- sync:/src/model.py -->\n\n<!--\niref:/src/b.py\n-->")
      .replace("A session ends", "A session <!-- iref:/src/c.py@3f9a1c2e --> ends")
      .replaceAll("\n", "\r\n");
    assert.equal(stamp(`\uFEFF${edited}`), expected);
    assert.equal(stamp(spec.replaceAll("\n", "\r")), expected);
    // A change in any section changes the stamp.
    assert.notEqual(stamp(spec.replace("8 hours", "9 hours")), expected);
    assert.notEqual(stamp(spec.replace("15 minutes", "30 minutes")), expected);
  });

  it("hashes the section under a heading, with its subsections, when the ref has a heading", () => {
    const text =
      "# Spec\n\nIntro.\n\n## Tokens\n\nA token lasts 15 minutes.\n\n### Refresh\n\nOnce.\n\n## Sessions\n\nA session ends after 8 hours.\n";
    const section = (source: string, slug: string): string =>
      stampOf(stampLines("docs/spec.md", source), extractHeadings(source), slug);
    assert.equal(section(text, "tokens"), sha("## Tokens\nA token lasts 15 minutes.\n### Refresh\nOnce."));
    assert.equal(section(text, "sessions"), sha("## Sessions\nA session ends after 8 hours."));
    assert.equal(section(text, "spec"), stamp(text));
    // A change in another section does not change the stamp. A change in a subsection does.
    assert.equal(section(text.replace("8 hours", "9 hours"), "tokens"), section(text, "tokens"));
    assert.equal(section(text.replace("Intro.", "Start."), "tokens"), section(text, "tokens"));
    assert.notEqual(section(text.replace("Once.", "Twice."), "tokens"), section(text, "tokens"));
  });

  it("counts the comments that hold no ref, doc comments and docstrings too", () => {
    assert.notEqual(stamp(spec.replace("A token lasts 15 minutes.", "A token lasts 15 minutes. <!-- note -->")), stamp(spec));
    const model = '"""A token lasts 15 minutes."""\nTOKEN_MINUTES = 15  # sync:/docs/spec.md#tokens@3f9a1c2e\n';
    assert.equal(stamp(model, "src/model.py"), sha('"""A token lasts 15 minutes."""\nTOKEN_MINUTES = 15'));
    assert.notEqual(stamp(model.replace("15 minutes", "30 minutes"), "src/model.py"), stamp(model, "src/model.py"));
  });

  it("counts the other text of a comment that holds a ref, but not the ref and the spaces next to it", () => {
    const model = (docstring: string): string => stamp(`${docstring}\nTOKEN_MINUTES = 15\n`, "src/model.py");
    const plain = model('"""Tokens last 15 minutes."""');
    assert.equal(model('"""Tokens last 15 minutes. sync:/docs/spec.md#tokens@3f9a1c2e"""'), plain);
    assert.notEqual(model('"""Tokens last 30 minutes. sync:/docs/spec.md#tokens@3f9a1c2e"""'), plain);
    const note = spec.replace("A token lasts 15 minutes.", "A token lasts 15 minutes. <!-- TTL is configurable -->");
    assert.equal(stamp(note.replace("configurable -->", "configurable sync:/src/x.py -->")), stamp(note));
    assert.equal(stamp(note.replace("TTL is", "TTL iref:/src/x.py is")), stamp(note));
    assert.notEqual(stamp(note.replace("configurable", "fixed")), stamp(note));
  });

  it("does not count a line of a doc comment that holds only a ref and the comment's leader", () => {
    const code = (comment: string): string => stamp(`${comment}\nexport const TTL = 15;\n`, "src/model.ts");
    const plain = code("/**\n * Token lifetime.\n */");
    assert.equal(code("/**\n * Token lifetime.\n * sync:/docs/spec.md@3f9a1c2e\n */"), plain);
    assert.equal(code("/**\n * Token lifetime.\n * - sync:/docs/spec.md iref:/docs/a.md\n */"), plain);
    assert.equal(stamp("/* Token lifetime.\n * iref:/a.md\n */\nx;\n", "src/a.c"), stamp("/* Token lifetime.\n */\nx;\n", "src/a.c"));
    // A ref on a line that holds only the leader, and a line with the leader alone, do not count.
    const separated = "/**\n * Token lifetime.\n *\n * Details.\n */";
    assert.equal(code(separated.replace(" *\n", " * sync:/docs/spec.md\n")), code(separated));
    assert.equal(code(separated), code("/**\n * Token lifetime.\n * Details.\n */"));
    assert.equal(code(separated.replaceAll("\n", "\r")), code(separated));
    // The words on the line of a ref still count.
    assert.notEqual(code("/**\n * Token lifetime.\n * See sync:/docs/spec.md\n */"), plain);
  });

  it("does not count a comment that holds only refs and markers that have letters", () => {
    const same = (path: string, code: string, comment: string): void => {
      assert.equal(stamp(`${code}${comment}\n`, path), stamp(code, path), `${path}: ${comment}`);
    };
    same("run.bat", "@echo off\nset TTL=15\n", "REM iref:/a.py");
    same("run.bat", "@echo off\nset TTL=15\n", "@rem iref:/a.py");
    same("model.vb", "Dim ttl = 15\n", "Rem iref:/a.py");
    same("model.rb", "TTL = 15\n", "=begin\niref:/a.py\n=end");
    same("model.pl", "my $ttl = 15;\n", "=pod\n\niref:/a.py\n\n=cut");
    same("model.pl", "my $ttl = 15;\n", "=begin comment\n\niref:/a.py\n\n=end comment\n\n=cut");
    same("model.pl", "my $ttl = 15;\n", "=for comment iref:/a.py\n\n=cut");
    same("model.py", "TTL = 15\n", 'r"""iref:/a.py"""');
    // A marker word that is not at the start or the end of the comment still counts.
    assert.notEqual(stamp("x = 1\n# rem iref:/a.py\n", "model.py"), stamp("x = 1\n", "model.py"));
    assert.notEqual(stamp("TTL = 15\n=head1 NAME\niref:/a.py\n=cut\n", "model.pl"), stamp("TTL = 15\n", "model.pl"));
  });

  it("finds the comments after it removes a byte order mark", () => {
    const model = '"""sync:/docs/spec.md"""\nx = 1\n';
    assert.equal(stamp(`\uFEFF${model}`, "src/model.py"), stamp(model, "src/model.py"));
    assert.equal(stamp(model, "src/model.py"), sha("x = 1"));
  });

  it("finds the same comments as check when a string holds a lone line end", () => {
    // check finds this ref, so stamp writes a stamp into it: the stamp of the file must not change.
    const code = 'char *s = "a\r"; // sync:/docs/spec.md\nint y;\n';
    assert.equal(stamp(code.replace("spec.md", "spec.md@3f9a1c2e"), "src/a.c"), stamp(code, "src/a.c"));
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
    assert.equal(repo.stamp("docs/current.md"), repo.stamp("docs/spec.md"));
    assert.equal(repo.invalidate("docs/spec.md"), true);
    assert.equal(repo.invalidate("docs/spec.md"), false);
    assert.equal(repo.headings("docs/current.md").length, 2);
    assert.equal(repo.invalidate("docs/spec.md"), true);
  });

  it("caches the stamps of a file, and invalidate tells whether it forgot any", async () => {
    const repo = await Repo.open(fixture.root);
    assert.equal(repo.invalidate("docs/spec.md"), false);
    assert.equal(repo.stamp("docs/spec.md"), sha("# Spec\n## Tokens\nA token lasts 15 minutes."));
    assert.equal(repo.invalidate("src/model.py"), false);
    assert.equal(repo.invalidate("docs/spec.md"), true);
    assert.equal(repo.invalidate("docs/spec.md"), false);
    assert.equal(repo.stamp("src/model.py"), sha("TOKEN_MINUTES = 15"));
    assert.equal(repo.invalidate(), true);
    assert.equal(repo.invalidate(), false);
  });
});
