import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commentSpans, findRefs, valueStartAt } from "../src/comments.js";
import { DEFAULT_PROTOCOLS } from "../src/syntax.js";

// In each text, refs that must be found point at /yes…, and refs that must not be found point at /no.
const raws = (path: string, ...lines: string[]): string[] => findRefs(path, lines.join("\n")).map((ref) => ref.raw);

describe("findRefs", () => {
  it("keeps the offsets of the ref in the whole text", () => {
    const text = 'const a = "iref:/no";\n// see iref:/yes.md';
    const [ref] = findRefs("a.ts", text);
    assert.equal(ref?.start, text.indexOf("iref:/yes"));
    assert.equal(ref?.end, text.length);
  });

  it("finds nothing in a file of an unknown language", () => {
    assert.deepEqual(raws("notes.txt", "# iref:/no"), []);
    assert.deepEqual(raws("LICENSE", "// iref:/no"), []);
    assert.equal(commentSpans("data.csv", "x"), undefined);
  });

  it("still does not match the escaped form", () => {
    assert.deepEqual(raws("a.ts", "// iref\\:/no"), []);
  });

  it("uses the given protocols", () => {
    assert.deepEqual(
      findRefs("a.py", "# sync:/yes iref:/no", ["sync"]).map((ref) => ref.raw),
      ["sync:/yes"],
    );
  });
});

describe("findRefs in YAML values", () => {
  const values = (...lines: string[]): string[] =>
    findRefs("a.yaml", lines.join("\n"), DEFAULT_PROTOCOLS, true).map((ref) => ref.raw);

  it("finds a ref that is a whole value, plain or in quotes, also an item of a flow collection", () => {
    assert.deepEqual(
      values(
        "a: iref:/yes1",
        'b: "iref:/yes2"  # a comment',
        "c:",
        "  - - 'iref:/yes3'",
        "d: [iref:/yes4,iref:/yes5, 'iref:/yes6']",
        "e: {f: iref:/yes7, g: [x,",
        "  y, iref:/yes8]}",
        "h: iref:/yes9",
        "",
        "  # a comment",
        "i:",
        "  - iref:/yes10",
        "  - x",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3", "iref:/yes4", "iref:/yes5", "iref:/yes6", "iref:/yes7", "iref:/yes8", "iref:/yes9", "iref:/yes10"],
    );
  });

  it("finds a value under its key, after an anchor or a tag, and in a list that goes across lines", () => {
    assert.deepEqual(
      values("a:", "  iref:/yes1", "b: &x iref:/yes2", "c: !!str iref:/yes3", "d: *x", "e: [", "  iref:/yes4,", "  iref:/yes5", "]"),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3", "iref:/yes4", "iref:/yes5"],
    );
  });

  it("keeps the offsets of the ref, also in quotes", () => {
    const text = "\uFEFFa: 'iref:/yes'\r\n";
    const [ref] = findRefs("a.yaml", text, DEFAULT_PROTOCOLS, true);
    assert.equal(ref?.start, text.indexOf("iref:/yes"));
    assert.equal(ref?.end, text.indexOf("'\r"));
  });

  it("does not find a ref in a longer value, a block or a key", () => {
    for (const text of [
      "key: sync:/docs/a.md, see also the model",
      "note: Tokens, sync:/docs/a.md",
      "note: foo {sync:/docs/a.md}",
      'note: a, "sync:/docs/a.md"',
      'key: foo - "sync:/docs/a.md"',
      "key: a[sync:/docs/a.md]",
      "key: [sync:/docs/a.md and more]",
      "key: |-\n  sync:/docs/a.md",
      "sync:/docs/a.md: x",
      "{sync:/docs/a.md}",
    ]) {
      assert.deepEqual(values(text), [], text);
    }
  });

  it("does not find a plain ref that continues an earlier line or that the next lines continue", () => {
    assert.deepEqual(values("a: iref:/no", "  goes on", "b:", "  - iref:/no", "", "    goes on", "c: iref:/yes"), ["iref:/yes"]);
    assert.deepEqual(values("a: some text", "  - iref:/no", "b: x"), []);
    assert.deepEqual(values("- some text", "  - iref:/no"), []);
  });

  it("still finds the later values after a bracket that is not closed", () => {
    assert.deepEqual(values("title: [draft", "k: iref:/yes"), ["iref:/yes"]);
  });

  it("does not find a ref in quotes that are not closed", () => {
    for (const text of ["a: 'iref:/docs/no.md", 'a: "iref:/docs/no.md', "a: 'iref:/docs/no.md\n", "a: '", "a: \""]) {
      assert.deepEqual(values(text), [], text);
    }
  });
});

describe("valueStartAt", () => {
  // The text before `|` is the text before the cursor.
  const startAt = (path: string, marked: string): number | undefined => {
    const offset = marked.indexOf("|");
    return valueStartAt(path, marked.slice(0, offset) + marked.slice(offset + 1), offset);
  };

  it("gives the start of the value that the cursor is in, after its quote", () => {
    assert.equal(startAt("a.yaml", "spec: sync:/do|"), 6);
    assert.equal(startAt("a.yaml", "spec: 'sync:/do|'"), 7);
    assert.equal(startAt("a.yaml", 'spec: "sync:/do|'), 7);
    assert.equal(startAt("a.yaml", "- sync:|"), 2);
  });

  it("gives the start of the list item that the cursor is in", () => {
    assert.equal(startAt("a.yaml", "specs: [sync:/a.md,sync:/|]"), 19);
    assert.equal(startAt("a.yaml", "specs: [sync:/a.md, sync:/|]"), 20);
  });

  it("gives no start for a value on an earlier line or in a file that is not YAML", () => {
    assert.equal(startAt("a.yaml", "a: b\n|"), undefined);
    assert.equal(startAt("a.ts", "spec: sync:/|"), undefined);
  });
});

describe("comments by language", () => {
  it("JavaScript and TypeScript", () => {
    assert.deepEqual(
      raws(
        "a.ts",
        "// iref:/yes1",
        "/** JSDoc",
        " * iref:/yes2 */",
        'const a = "// iref:/no", b = \'/* iref:/no */\';',
        "const c = `",
        "  // iref:/no",
        "`;",
        "const re = /\"/g; // iref:/yes3",
        "const d = x / 2; // iref:/yes4",
        "const e = /[/*]/u.test(s); const f = 'x'; // iref:/yes5",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3", "iref:/yes4", "iref:/yes5"],
    );
    assert.deepEqual(raws("a.tsx", "<div>{/* iref:/yes */}</div>", "<p>See https://iref:/no</p>"), ["iref:/yes"]);
    assert.deepEqual(raws("a.tsx", "const e = <span style={{ w: 1 }} />; // iref:/yes"), ["iref:/yes"]);
    assert.deepEqual(
      raws("a.js", "const html = `<p>${items.map((i) => `<li>${i /* iref:/yes1 */}</li>`)}</p> // iref:/no`; // iref:/yes2"),
      ["iref:/yes1", "iref:/yes2"],
    );
  });

  it("Python, with docstrings as comments", () => {
    assert.deepEqual(
      raws(
        "a.py",
        '#!/usr/bin/env python',
        '"""Module docs: iref:/yes1"""',
        "x = 'iref:/no'  # iref:/yes2",
        's = "# iref:/no"',
        'y = """iref:/no"""',
        "def f(a,",
        "      b) -> str:",
        '    r"""Function docs.',
        "",
        "    iref:/yes3",
        '    """',
        "    return g(",
        '        """iref:/no""",',
        "    )",
        "class C:",
        "    '''iref:/yes4'''",
        "TABLE = {}",
        '"""iref:/yes5"""',
        'z = ("a"',
        '     """iref:/no""")',
        'MODE = "x"',
        '"iref:/yes6"',
        'f"""iref:/no"""',
        "items = [",
        '    "iref:/no",',
        "]",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3", "iref:/yes4", "iref:/yes5", "iref:/yes6"],
    );
  });

  it("C, C++, C#, Java and Go", () => {
    assert.deepEqual(
      raws(
        "a.cpp",
        "auto s = R\"x(// iref:/no)x\"; // iref:/yes1",
        "char q = '\"'; /* iref:/yes2 */",
        "s = \"\\\"// iref:/no\";",
        "case 1://iref:/yes3",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3"],
    );
    assert.deepEqual(raws("a.cs", 'var p = @"C:\\"; // iref:/yes', 'var r = """', "// iref:/no", '""";'), ["iref:/yes"]);
    assert.deepEqual(raws("A.java", 'String t = """', "  // iref:/no", '  """; // iref:/yes'), ["iref:/yes"]);
    assert.deepEqual(raws("a.go", "s := `// iref:/no` // iref:/yes"), ["iref:/yes"]);
  });

  it("Rust, with lifetimes, raw strings and nested comments", () => {
    assert.deepEqual(
      raws(
        "a.rs",
        "fn f<'a>(x: &'a str) {} // iref:/yes1",
        "let q = b'\"'; // iref:/yes2",
        'let r = r#"// iref:/no " still"#;',
        "/* outer /* inner */ iref:/yes3 */",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3"],
    );
  });

  it("shell scripts", () => {
    assert.deepEqual(
      raws(
        "a.sh",
        'echo "# iref:/no" # iref:/yes1',
        "echo ${#x} a#iref:/no it\\'s # iref:/yes2",
        "cat <<'EOF'",
        "# iref:/no",
        "EOF",
        "# iref:/yes3",
        "v=\"$(awk '{ print \"x\" }' f)\" # iref:/yes4",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3", "iref:/yes4"],
    );
    assert.deepEqual(raws("run", "#!/usr/bin/env bash", "# iref:/yes"), ["iref:/yes"]);
  });

  it("Ruby, Perl and PHP", () => {
    assert.deepEqual(
      raws("a.rb", 'puts "#{h["k"]} # iref:/no" # iref:/yes0', "list<<item # iref:/yes1", "text = <<~EOS", "  # iref:/no", "EOS", "=begin", "iref:/yes2", "=end"),
      ["iref:/yes0", "iref:/yes1", "iref:/yes2"],
    );
    assert.deepEqual(raws("a.pl", "my $n = $#list; # iref:/yes"), ["iref:/yes"]);
    assert.deepEqual(raws("a.php", "#[Attr] // iref:/yes1", "$s = '# iref:/no'; # iref:/yes2"), ["iref:/yes1", "iref:/yes2"]);
  });

  it("SQL, Lua and Haskell", () => {
    assert.deepEqual(raws("a.sql", "SELECT '-- iref:/no', $$ -- iref:/no $$; -- iref:/yes"), ["iref:/yes"]);
    assert.deepEqual(raws("a.lua", "s = [[ -- iref:/no ]] --[==[ iref:/yes1 ]==] -- iref:/yes2"), ["iref:/yes1", "iref:/yes2"]);
    assert.deepEqual(raws("a.hs", "a --> b -- iref:/yes1", "{- {- -} iref:/yes2 -}"), ["iref:/yes1", "iref:/yes2"]);
  });

  it("YAML, TOML and JSON", () => {
    assert.deepEqual(
      raws(
        "a.yml",
        'key: "# iref:/no" # iref:/yes1',
        "url: http://x#iref:/no",
        "name: It's # iref:/yes2",
        "run: |",
        "  # iref:/no",
        "next: 1 # iref:/yes3",
        "args:",
        "  - |",
        "    # iref:/no",
        "  - b # iref:/yes4",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3", "iref:/yes4"],
    );
    assert.deepEqual(raws("a.toml", 'a = "# iref:/no" # iref:/yes'), ["iref:/yes"]);
    assert.deepEqual(raws("a.graphql", '"""iref:/yes"""', 'type A { b(c: "iref:/no"): Int }'), ["iref:/yes"]);
    assert.deepEqual(raws("tsconfig.json", '{ "a": "iref:/no" } // iref:/yes'), ["iref:/yes"]);
  });

  it("Markdown: HTML comments outside code", () => {
    assert.deepEqual(
      raws(
        "a.md",
        "---",
        "title: x # iref:/yes1",
        "---",
        "Text iref:/no and `<!-- iref:/no -->`.",
        "<!-- iref:/yes2 -->",
        "```markdown",
        "<!-- iref:/no -->",
        "```",
        "~~~~",
        "<!-- iref:/no -->",
        "~~~~",
        "A lone ` backtick <!-- iref:/yes3 -->",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3"],
    );
  });

  it("HTML with script and style", () => {
    assert.deepEqual(
      raws(
        "a.vue",
        "<p>iref:/no</p> <!-- iref:/yes1 -->",
        '<script setup lang="ts">',
        'const s = "iref:/no"; // iref:/yes2',
        "</script>",
        '<style lang="scss">',
        "a { b: url(http://x/iref:/no); } // iref:/yes3",
        "</style>",
      ),
      ["iref:/yes1", "iref:/yes2", "iref:/yes3"],
    );
  });

  it("files known by name or by content", () => {
    assert.deepEqual(raws("Dockerfile", "RUN echo '#iref:/no'", "# iref:/yes"), ["iref:/yes"]);
    assert.deepEqual(raws("Makefile", "a: ; echo \\#iref:/no # iref:/yes1", '\t@echo "# iref:/no" # iref:/yes2'), [
      "iref:/yes1",
      "iref:/yes2",
    ]);
    assert.deepEqual(raws("a.astro", "---", "// iref:/yes1", "---", "<p>{/* iref:/yes2 */}</p>"), ["iref:/yes1", "iref:/yes2"]);
    assert.deepEqual(raws("lib/x.m", "#import <Foundation/Foundation.h>", "// iref:/yes"), ["iref:/yes"]);
    assert.deepEqual(raws("lib/y.m", "x = 'a' % iref:/yes"), ["iref:/yes"]);
  });
});
