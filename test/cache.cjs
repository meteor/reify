"use strict";

const assert = require("assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "reify-cache-"));
const file = path.join(dir, "test.js");
const cache = path.join(dir, ".reify-cache");
const entries = () => fs.readdirSync(cache);
const modulePath = require.resolve("../node");
const compiler = require.resolve("../lib/compiler");

function run(parser, tla, version, defaults, engine = process.env.REIFY_ENGINE || "js") {
  const script = `
    const c = require(${JSON.stringify(compiler)});
    const compile = c.compile;
    let calls = 0;
    c.compile = (...args) => { ++calls; return compile(...args); };
    require(${JSON.stringify(modulePath)})(${JSON.stringify(defaults || {})});
    const result = require("./test.js");
    console.log(JSON.stringify([result.value, calls]));
  `;
  return JSON.parse(execFileSync(process.execPath, ["-e", script], {
    cwd: dir, env: Object.assign({}, process.env, {
      REIFY_TLA: String(tla), REIFY_PARSER: parser, REIFY_VERSION: version || "0.25.4",
      REIFY_ENGINE: engine
    }), timeout: 10000
  }));
}

try {
  fs.writeFileSync(path.join(dir, "package.json"),
    JSON.stringify({ dependencies: { "@meteorjs/reify": "*" } }));
  const stamp = new Date();
  fs.writeFileSync(file, 'import "assert"; export const value = 1;');
  fs.utimesSync(file, stamp, stamp);
  assert.deepStrictEqual(run("acorn", true), [1, 1]);
  assert.deepStrictEqual(run("acorn", true), [1, 0]);
  fs.writeFileSync(path.join(cache, entries()[0]), "invalid entry");
  assert.deepStrictEqual(run("acorn", true), [1, 1]);
  assert.deepStrictEqual(run("acorn", false), [1, 1]);
  assert.deepStrictEqual(run("babel", false), [1, 1]);
  assert.deepStrictEqual(run("babel", false, "0.25.5"), [1, 1]);
  assert.deepStrictEqual(run("babel", false, null, { avoidModernSyntax: true }), [1, 1]);
  assert.strictEqual(entries().length, 5);
  // Changing a built-in parser after loading the hook must invalidate
  // both the disk hit and the hook's in-memory entry for the same source.
  for (const parser of ["acorn", "babel", "top-level"]) {
    if (parser === "top-level") assert.deepStrictEqual(run(parser, false), [1, 1]);
    const reader = require.resolve("../lib/parsers/" + parser);
    const script = `
      const assert = require("assert");
      const compiler = require(${JSON.stringify(compiler)});
      const compile = compiler.compile;
      let calls = 0, tokens = 0;
      compiler.compile = (...args) => { ++calls; return compile(...args); };
      require(${JSON.stringify(modulePath)});
      const options = require(${JSON.stringify(reader)}).options;
      function load() {
        delete require.cache[require.resolve("./test.js")];
        assert.strictEqual(require("./test.js").value, 1);
      }
      load();
      assert.strictEqual(calls, 0);
      if (options.plugins) {
        options.plugins.find(Array.isArray)[1].proposal = "fsharp";
      } else {
        options.onToken = () => ++tokens;
      }
      load();
      assert.strictEqual(calls, 1);
      if (!options.plugins) assert(tokens > 0);
    `;
    execFileSync(process.execPath, ["-e", script], {
      cwd: dir, timeout: 10000, env: { ...process.env, REIFY_PARSER: parser,
        REIFY_TLA: "false", REIFY_VERSION: "0.25.4" }
    });
  }
  fs.writeFileSync(file, 'import "assert"; export const value = 2;');
  fs.utimesSync(file, stamp, stamp);
  assert.deepStrictEqual(run("acorn", true), [2, 1]);
  // Roll back across an existing cache, not just a fresh installation.
  for (const [mode, calls] of [["js", 1], ["auto", 1], ["shadow", 1], ["js", 0], ["auto", 0]]) {
    assert.deepStrictEqual(run("acorn", false, null, null, mode), [2, calls]);
  }
  // The parser dependency must not itself use the consumer's parser.
  fs.mkdirSync(path.join(dir, "node_modules"));
  const custom = path.join(dir, "node_modules/parser.cjs");
  const log = path.join(dir, "parser.log");
  const acorn = require.resolve("../lib/parsers/acorn");
  fs.writeFileSync(custom, `
    const parse = require(${JSON.stringify(acorn)}).parse;
    exports.parse = source => {
      require("fs").appendFileSync(${JSON.stringify(log)}, "x");
      return parse(source);
    };
  `);
  const pkg = path.join(dir, "package.json");
  const original = fs.readFileSync(pkg);
  fs.writeFileSync(pkg, JSON.stringify({
    ...JSON.parse(original), "@meteorjs/reify": { parser: custom }
  }));
  const count = entries().length;
  assert.deepStrictEqual(run("acorn", false), [2, 1]);
  assert.deepStrictEqual(run("acorn", false), [2, 1]);
  assert.strictEqual(fs.readFileSync(log, "utf8"), "xx");
  assert.strictEqual(entries().length, count);
  fs.writeFileSync(pkg, original);
  fs.renameSync(cache, cache + "-old");
  fs.writeFileSync(cache, "not a directory");
  assert.deepStrictEqual(run("acorn", false), [2, 1]);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
