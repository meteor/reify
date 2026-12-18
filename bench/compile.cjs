"use strict";

// Each arm starts a fresh process. Load and hash the corpus outside timing.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { createHash } = require("crypto");
const { performance } = require("perf_hooks");
const root = path.resolve(__dirname, "..");
const env = process.env;

function inputs(name) {
  const many = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
  const read = file => fs.readFileSync(file, "utf8");
  if (name === "meteor-packages" || name === "meteor-transform") {
    const cwd = env.METEOR_CHECKOUT;
    if (!cwd) throw new Error("Set METEOR_CHECKOUT to a pinned Meteor checkout");
    const paths = name === "meteor-transform" ? JSON.parse(fs.readFileSync(0, "utf8")) :
      packagePaths(cwd);
    if (!paths.length) throw new Error("Empty package corpus");
    return paths.map(file => read(path.join(cwd, file)));
  }
  if (name === "meteor") {
    return [
      "base64/base64", "diff-sequence/diff", "ejson/ejson", "ejson/utils",
      "ejson/stringify", "ddp-common/utils", "minimongo/cursor", "tracker/tracker",
      "dynamic-import/client", "modules/reify", "ddp-client/common/document_processors",
      "standard-minifier-js/plugin/stats", "hot-module-replacement/client"
    ].map(f => read(path.join(env.METEOR_CHECKOUT, "packages", f + ".js")));
  }
  if (name === "generated") {
    return many(100, i => read(path.join(env.GENERATED, `mod${i}.js`)));
  }
  if (name === "plain" || name === "comment") {
    return many(1000, i => (name === "comment" ? "/* export */ " : "") +
      `module.exports = require("./x${i}");`);
  }
  if (name === "small" || name === "first") {
    return many(name === "small" ? 1000 : 10,
      i => `import {x} from './m${i}'; export let y=x; export function inc(){y++}`);
  }
  throw new Error("Unknown corpus " + name);
}

function packagePaths(cwd) {
  return execFileSync("git", ["ls-files", "-z", "--", "packages/*.js"], { cwd, encoding: "utf8" })
    .split("\0").filter(Boolean);
}

// Select changed files with JS once in a separate process. Neither timed
// arm gets a priming pass or a list filtered by the candidate's behavior.
function changedPaths() {
  const cwd = env.METEOR_CHECKOUT;
  if (!cwd) throw new Error("Set METEOR_CHECKOUT to a pinned Meteor checkout");
  const { compile } = require("../lib/compiler");
  return packagePaths(cwd).filter(file => !compile(fs.readFileSync(path.join(cwd, file), "utf8"), {
    generateLetDeclarations: true, enforceStrictMode: false,
    dynamicImport: true, topLevelAwait: false
  }).identical);
}

function measure(arm, name) {
  const dir = arm === "stock" ? path.resolve(env.STOCK_REIFY) : root;
  const files = inputs(name);
  const start = performance.now();
  const compiler = require(path.join(dir, "lib/compiler"));
  const parser = env.REIFY_PARSER || "acorn";
  const options = {
    parse: require(path.join(dir, "lib/parsers", parser)).parse, ast: false,
    generateLetDeclarations: true, avoidModernSyntax: false, enforceStrictMode: false,
    dynamicImport: true, topLevelAwait: false
  };
  const loadMs = performance.now() - start;
  const heap = () => process.memoryUsage().heapUsed;
  const heapStart = heap();
  const pass = () => files.map(file => compiler.compile(file, options));
  const warm = ["plain", "comment", "meteor"].includes(name);
  if (warm) pass();
  const loops = warm ? 10 : 1;
  const cpu = process.cpuUsage();
  const t = performance.now();
  let results;
  for (let i = 0; i < loops; i++) results = pass();
  const wallMs = (performance.now() - t) / loops;
  const usage = process.cpuUsage(cpu);
  const heapEnd = heap();
  const rss = process.resourceUsage().maxRSS;
  const digest = createHash("sha256");
  let outputBytes = 0;
  for (const result of results) {
    digest.update(JSON.stringify([result.identical, result.code]));
    outputBytes += Buffer.byteLength(result.code);
  }
  if (global.gc) global.gc();
  const bytes = files.reduce((total, f) => total + Buffer.byteLength(f), 0);
  const engines = ["auto", "shadow", "native-required"].includes(arm)
    ? require("../node/engine").stats : undefined;
  if (arm === "native-required" &&
      (engines.accepted !== files.length * (loops + Number(warm)) ||
       engines.bytes !== bytes * (loops + Number(warm)))) {
    throw new Error(`Missing native work: ${name}`);
  }
  return {
    arm, name, parser, node: process.version, files: files.length, bytes, outputBytes,
    identical: results.filter(r => r.identical).length, hash: digest.digest("hex"),
    loops, loadMs, wallMs, cpuMs: (usage.user + usage.system) / 1000 / loops,
    mibPerSec: bytes / 1048.576 / wallMs, rssKiB: rss, heapStart, heapEnd, heapAfterGC: heap(),
    engines
  };
}

if (process.argv[2] === "--select") {
  console.log(JSON.stringify(changedPaths()));
} else if (process.argv[2] === "--child") {
  console.log(JSON.stringify(measure(process.argv[3], process.argv[4])));
} else {
  const arms = (env.ARMS || "stock,js").split(",");
  const trials = Number(env.TRIALS || 30);
  const names = process.argv.slice(2);
  if (!names.length) names.push("first", "small", "plain", "comment");
  for (const name of names) {
    const input = name === "meteor-transform" ? execFileSync(process.execPath, [
      __filename, "--select"
    ], { env: { ...env, REIFY_ENGINE: "js", REIFY_PARSER: env.REIFY_PARSER || "acorn" } }) : undefined;
    let hash;
    for (let pair = 0; pair < trials; ++pair) {
      for (const arm of pair % 2 ? arms.slice().reverse() : arms) {
        const row = JSON.parse(execFileSync(process.execPath, [
          "--expose-gc", __filename, "--child", arm, name
        ], { input, env: { ...env, REIFY_ENGINE: arm === "stock" ? "js" : arm }, timeout: 120000 }));
        if (hash && hash !== row.hash) throw new Error(`Output mismatch: ${name}/${arm}`);
        hash = row.hash;
        console.log(JSON.stringify({ pair, ...row }));
      }
    }
  }
}
