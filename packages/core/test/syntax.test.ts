import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LineIndex, scanRefs } from "../src/syntax.js";

const raws = (text: string): string[] => scanRefs(text).map((ref) => ref.raw);

describe("scanRefs", () => {
  it("finds refs in comments of any language", () => {
    assert.deepEqual(raws("// see iref:./retry.ts#backoff"), ["iref:./retry.ts#backoff"]);
    assert.deepEqual(raws("# schema: iref:/db/schema.sql"), ["iref:/db/schema.sql"]);
    assert.deepEqual(raws("-- mirrored in iref:/src/models/user.py"), ["iref:/src/models/user.py"]);
  });

  it("splits a stamp off the end of a ref, and reads a ref without one as before", () => {
    const parts = (text: string): unknown[] =>
      scanRefs(text).map((ref) => [ref.raw, ref.path, ref.fragment, ref.stamp]);
    assert.deepEqual(parts("sync:/a.md#b@3f9a1c2e iref:/a.md@3f9a1c2e."), [
      ["sync:/a.md#b@3f9a1c2e", "/a.md", "b", "3f9a1c2e"],
      ["iref:/a.md@3f9a1c2e", "/a.md", undefined, "3f9a1c2e"],
    ]);
    assert.deepEqual(parts("iref:/a.md#b iref:/lib/@scope/x.ts iref:/a@3F9A1C2E"), [
      ["iref:/a.md#b", "/a.md", "b", undefined],
      ["iref:/lib/@scope/x.ts", "/lib/@scope/x.ts", undefined, undefined],
      ["iref:/a@3F9A1C2E", "/a@3F9A1C2E", undefined, undefined],
    ]);
    // With nothing before `@`, there is no stamp, so the ref is wrong as it was before stamps.
    assert.deepEqual(parts("iref:@3f9a1c2e iref:/a.md#@3f9a1c2e"), [
      ["iref:@3f9a1c2e", "@3f9a1c2e", undefined, undefined],
      ["iref:/a.md#@3f9a1c2e", "/a.md", "@3f9a1c2e", undefined],
    ]);
  });

  it("splits path and fragment", () => {
    const [ref] = scanRefs("x iref:../api.md#auth y");
    assert.equal(ref?.path, "../api.md");
    assert.equal(ref?.fragment, "auth");
    assert.equal(ref?.start, 2);
    assert.equal(ref?.end, 2 + "iref:../api.md#auth".length);
  });

  it("trims comment ends and sentence punctuation", () => {
    assert.deepEqual(raws("<!--iref:./a.md-->"), ["iref:./a.md"]);
    assert.deepEqual(raws("<!-- iref:./a.md#intro-->"), ["iref:./a.md#intro"]);
    assert.deepEqual(raws("/*iref:./a.ts*/"), ["iref:./a.ts"]);
    assert.deepEqual(raws("see iref:./a.md."), ["iref:./a.md"]);
    assert.deepEqual(raws("see iref:./a.md#b, and iref:/c/!"), ["iref:./a.md#b", "iref:/c/"]);
    assert.deepEqual(raws("(iref:/a.md#x):"), ["iref:/a.md#x"]);
    assert.deepEqual(raws("iref:./a.md#."), ["iref:./a.md"]);
  });

  it("stops at quotes, brackets and whitespace", () => {
    assert.deepEqual(raws('"iref:/a.ts" `iref:/b.ts` [iref:/c.ts] {iref:/d.ts}'), [
      "iref:/a.ts",
      "iref:/b.ts",
      "iref:/c.ts",
      "iref:/d.ts",
    ]);
  });

  it("needs a boundary before the prefix", () => {
    assert.deepEqual(raws("xiref:/a.ts my-iref:/a.ts _iref:/a.ts éiref:/a.ts async:/a.ts"), []);
    assert.deepEqual(raws("ref:/a.ts nref:/a.ts"), []);
  });

  it("finds each protocol and records which one", () => {
    const found = scanRefs("iref:./b.md sync:../c.md#x");
    assert.deepEqual(
      found.map((ref) => [ref.protocol, ref.path, ref.fragment]),
      [
        ["iref", "./b.md", undefined],
        ["sync", "../c.md", "x"],
      ],
    );
  });

  it("uses only the given protocols", () => {
    const scan = (text: string, protocols: string[]): string[] => scanRefs(text, protocols).map((ref) => ref.raw);
    assert.deepEqual(scan("iref:/a.ts nref:/b.ts.", ["nref"]), ["nref:/b.ts"]);
    assert.deepEqual(scan("iref:/a.ts ref:/b.ts", ["ref"]), ["ref:/b.ts"]);
    assert.deepEqual(scan("my.ref:/a.ts myxref:/b.ts", ["my.ref"]), ["my.ref:/a.ts"]);
    assert.deepEqual(scan("<!--x+y:#a-->", ["x+y"]), ["x+y:#a"]);
  });

  it("does not match the escaped form", () => {
    assert.deepEqual(raws("write iref\\:/path to show the syntax"), []);
  });

  it("ignores a prefix with no path and no fragment", () => {
    assert.deepEqual(raws("the `iref:` prefix"), []);
    assert.deepEqual(raws("ends with iref:"), []);
    assert.deepEqual(raws("# iref: "), []);
    assert.deepEqual(raws("see iref:. and iref:#."), []);
    assert.deepEqual(raws("iref:#intro"), ["iref:#intro"]);
  });
});

describe("LineIndex", () => {
  it("maps offsets to 1-based lines and columns", () => {
    const index = new LineIndex("ab\ncd\r\nef");
    assert.deepEqual(index.position(0), { line: 1, col: 1 });
    assert.deepEqual(index.position(4), { line: 2, col: 2 });
    assert.deepEqual(index.position(7), { line: 3, col: 1 });
    assert.equal(index.lineText(2), "cd");
    assert.equal(index.lineText(3), "ef");
    assert.equal(index.lineCount, 3);
  });
});
