import assert from "assert";
import { compile } from "../lib/compiler.js";
import { files } from "./all-files.js";
import {
  basename,
  relative,
  sep,
} from "path";

const filesToTest = Object.create(null);
// The original .js snapshots omit whitespace on removed lines. Pin those
// bytes separately rather than storing trailing spaces in the repository.
const raw = {
  "export-all-multiple": "768e8d4e8b40af5a0f608c25ce223ea0296b118b507be8adba051ac026adc824",
  "mixed-keys": "1bbd67dd5878840cc2ad999db341e106c3acaf0094c76c9999b3f14c880443a4",
  "nested": "662701905a211383a13b6c79575321552c6910c5ab2ef21b944fa04e57f85cda",
  "only-nested": "fd2f2d14fafa1223ccec5423524dc71d2c16f65cf65487e7c01dc64a2f6db76d",
  "strict": "43df5f6c02e69593e51bcfb781ffade8f38340c1747841f18af69fafe6cc3be3"
};

Object.keys(files).forEach((absPath) => {
  const code = files[absPath];
  const relPath = relative(__dirname, absPath);
  const relParts = relPath.split(sep);

  if (relParts[0]  === "output") {
    const testName = relParts[1];
    const testType = basename(relParts[2], ".js");

    if (! filesToTest[testName]) {
      filesToTest[testName] = Object.create(null);
    }
    filesToTest[testName][testType] = code;
  }
});

describe("output", () => {
  function check(data, key) {
    const code = compile(data.actual, {
      parse: require("../lib/parsers/acorn.js").parse,
      topLevelAwait: key.startsWith('tla-'),
      dynamicImport: true
    }).code;

    // Consolidate semicolons, then trim blank lines and trailing whitespace.
    const actual = code.replace(/;{2,}/g, ";").replace(/^ +$/gm, "").trimRight();
    const expected = data.expected.trimRight();

    assert.strictEqual(actual, expected);
    if (raw[key]) {
      assert.strictEqual(require("crypto").createHash("sha256").update(code).digest("hex"), raw[key]);
    } else {
      assert.strictEqual(code, key.startsWith("tla-") && key !== "tla-sync-plain"
        ? data.expected.slice(0, -1) : data.expected);
    }

    const babel = () => compile(data.actual, {
      parse: require("../lib/parsers/babel.js").parse,
      topLevelAwait: key.startsWith("tla-"),
      dynamicImport: true
    }).code;
    if (key === "export-multi-namespace") {
      assert.throws(babel, SyntaxError);
    } else {
      // Babel treats the semicolon after this declaration as a separate node.
      assert.strictEqual(babel(), key === "anon-class" ? code.slice(0, -1) + ";\n" : code);
    }
  }

  Object.keys(filesToTest).forEach((key) => {
    const data = filesToTest[key];
    const testName = key.split("-").join(" ");

    it("compiles " + testName + " example as expected", () => {
      check(data, key);
    });
  });
});
