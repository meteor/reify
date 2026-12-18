"use strict";

// Test the files users install, including a real missing binding, outside
// the development tree and without access to its node_modules.
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(require("os").tmpdir(), "reify-consumer-"));
const engine = require("../node/engine");
const nativeName = engine.platformPackage();
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
  cwd: temp, encoding: "utf8", timeout: 120000
});

function probe(mode, native, requestNative = false) {
  const script = `
    const assert = require("assert");
    const name = "@meteorjs/reify";
    const { compile: transform } = require(name + "/lib/compiler");
    const compile = (text, options) => transform(text, { native: ${requestNative}, ...options });
    const source = "export const x=1;";
    assert.strictEqual(compile(source).code,
      '"use strict";module.export({x:()=>x},true);const x=1;');
    const live = compile("let x;export {x as y};x=2;");
    assert.strictEqual(live.code, '"use strict";module.export({y:()=>x});let x;module.runSetters(x=2,["y"]);');
    const asyncCode = compile("export default await import('x');",
      { topLevelAwait: true, dynamicImport: true }).code;
    assert(asyncCode.includes("module.exportDefault(await module.dynamicImport('x'));"));
    assert(asyncCode.endsWith("async: true });"));
    if (${native}) assert.strictEqual(require(name + "/node/engine").stats.accepted, 3);
    let calls = 0;
    const acorn = require(name + "/lib/parsers/acorn");
    if (process.env.REIFY_ENGINE !== "native-required") {
      compile(source, { parse(text) { ++calls; return acorn.parse(text); } });
      assert.strictEqual(calls, 1);
      assert.strictEqual(require(name + "/lib/parsers/babel").parse(source).type, "File");
      assert.strictEqual(typeof require(name + "/plugins/babel"), "function");
      require(name);
      assert.strictEqual(require("./module.js").x, 1);
      assert.strictEqual(require(name + "/package.json").browser, "lib/empty.js");
    }
    const loaded = Object.keys(require.cache).filter(file => file.endsWith(".node"));
    assert.strictEqual(loaded.length, ${native ? 1 : 0});
    if (${native}) assert(require(name + "/node/engine").stats.accepted > 0);
    console.log(process.env.REIFY_ENGINE, loaded);
  `;
  execFileSync(process.execPath, ["--unhandled-rejections=strict", "-e", script], {
    cwd: temp, env: { ...process.env, REIFY_ENGINE: mode, REIFY_TLA: "false",
      REIFY_PARSER: "acorn", NODE_PATH: "" }, stdio: "inherit", timeout: 15000
  });
}

// A host can inspect the counters before compiling any app code. Its hook
// then sees the engine itself while Node is still loading that module.
function engineFirst() {
  const script = `
    const assert = require("assert");
    const { compile } = require("@meteorjs/reify/lib/compiler");
    const engine = require.resolve("@meteorjs/reify/node/engine");
    const proto = require("module").prototype;
    const original = proto._compile;
    proto._compile = function (source, filename) {
      if (filename === engine) source = compile(source, { native: true }).code;
      return original.call(this, source, filename);
    };
    const { stats } = require(engine);
    assert.strictEqual(stats.accepted, 0);
    const result = compile("export let n=1;n++;", { native: true });
    assert(result.code.includes("module.runSetters"));
    assert.strictEqual(stats.accepted, 1);
  `;
  const env = { ...process.env, REIFY_PARSER: "acorn", NODE_PATH: "" };
  delete env.REIFY_ENGINE;
  execFileSync(process.execPath, ["-e", script], {
    cwd: temp, env, stdio: "inherit", timeout: 15000
  });
}

// A disabled addon can use JS. A real loader or compiler error must reach
// the caller, including a second caller in the same process.
function addonFailure(mode, failure) {
  const script = `
    const assert = require("assert");
    const failure = ${JSON.stringify(failure)};
    const error = Object.assign(new Error(failure), { code: "EIO" });
    let loads = 0;
    if (failure !== "disabled") {
      require("module")._extensions[".node"] = mod => {
        ++loads;
        if (failure === "read") throw error;
        mod.exports = { compileModule() { throw error; } };
      };
    }
    const { compile } = require("@meteorjs/reify/lib/compiler");
    const { stats } = require("@meteorjs/reify/node/engine");
    for (let i = 0; i < 2; ++i) {
      const run = () => compile("export const x=1;");
      if (failure !== "disabled") {
        assert.throws(run, thrown => thrown === error);
      } else if (process.env.REIFY_ENGINE === "native-required") {
        assert.throws(run, /Native compilation required: binding/);
      } else {
        assert.strictEqual(run().code, '"use strict";module.export({x:()=>x},true);const x=1;');
      }
    }
    assert.strictEqual(loads, failure === "disabled" ? 0 : 1);
    assert.strictEqual(stats.reasons.binding || 0, failure === "disabled" ? 2 : 0);
    assert.strictEqual(stats.accepted, 0);
  `;
  const flags = failure === "disabled" ? ["--no-addons"] : [];
  execFileSync(process.execPath, [...flags, "-e", script], {
    cwd: temp, env: { ...process.env, REIFY_ENGINE: mode, REIFY_TLA: "false",
      REIFY_PARSER: "acorn", NODE_PATH: "" }, stdio: "inherit", timeout: 15000
  });
}

// Two hooks in one process must respect the requiring package's range.
// Simulate a second patch with a private copy of the exact packed files.
function versions() {
  const first = path.join(temp, "node_modules/@meteorjs/reify");
  const second = path.join(temp, "other/node_modules/@meteorjs/reify");
  fs.cpSync(first, second, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(first, "package.json")));
  const version = manifest.version.replace(/\d+$/, patch => String(+patch + 1));
  fs.writeFileSync(path.join(second, "package.json"), JSON.stringify({ ...manifest, version }));
  for (const [dir, range] of [["one", manifest.version], ["two", version], ["both", "*"]]) {
    fs.mkdirSync(path.join(temp, dir));
    fs.writeFileSync(path.join(temp, dir, "package.json"), JSON.stringify({
      dependencies: { "@meteorjs/reify": range }
    }));
    fs.writeFileSync(path.join(temp, dir, "index.js"), `export const value="${dir}";`);
  }
  const script = `
    const assert = require("assert");
    const calls = [];
    for (const root of ${JSON.stringify([first, second])}) {
      const compiler = require(root + "/lib/compiler");
      const original = compiler.compile;
      compiler.compile = (...args) => { calls.push(root); return original(...args); };
      require(root);
    }
    for (const dir of ["one", "two", "both"]) assert.strictEqual(require("./" + dir).value, dir);
    assert.deepStrictEqual(calls, ${JSON.stringify([first, second, second])});
  `;
  execFileSync(process.execPath, ["-e", script], {
    cwd: temp, env: { ...process.env, REIFY_ENGINE: "js", REIFY_TLA: "false",
      REIFY_PARSER: "acorn", NODE_PATH: "" }, stdio: "inherit", timeout: 15000
  });
}

try {
  fs.writeFileSync(path.join(temp, "package.json"), JSON.stringify({ private: true }));
  fs.writeFileSync(path.join(temp, "module.js"), "export const x=1;");
  const [pkg] = JSON.parse(npm("pack", root, "--json", "--ignore-scripts"));
  assert(!pkg.files.some(f => f.path.endsWith(".node") || f.path.startsWith("native/")));
  const common = ["--ignore-scripts", "--no-audit", "--no-fund"];
  npm("install", ...common, "--omit=optional", "./" + pkg.filename, "@babel/parser@7.19.6");
  probe("auto", false);
  npm("ci", ...common, "--offline", "--omit=optional");
  probe("js", false);
  versions();
  if (process.argv.includes("--native")) {
    execFileSync(process.execPath, [path.join(root, "native/pack.cjs"), temp]);
    const tgz = fs.readdirSync(temp).find(file => file.includes("reify-native-") && file.endsWith(".tgz"));
    npm("install", ...common, "--offline", "--save-optional", "./" + tgz);
    probe("native-required", true);
    probe("auto", true);
    probe(undefined, true, true);
    probe("js", false, true);
    engineFirst();
    for (const mode of ["auto", "shadow", "native-required"]) {
      for (const failure of ["disabled", "read", "compile"]) addonFailure(mode, failure);
    }
    const binary = path.join(temp, "node_modules", nativeName, "reify.node");
    const manifest = path.join(temp, "node_modules", nativeName, "package.json");
    const original = JSON.parse(fs.readFileSync(manifest));
    fs.writeFileSync(manifest, JSON.stringify({ ...original, version: "0.0.0" }));
    probe("auto", false);
    fs.writeFileSync(manifest, JSON.stringify(original));
    fs.writeFileSync(binary, "not a native module");
    probe("auto", false);
    npm("ci", ...common, "--offline", "--omit=optional");
    assert(!fs.existsSync(binary));
    probe("auto", false);
  }
  console.log(pkg.filename, pkg.size, "bytes, packed consumer passed");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
