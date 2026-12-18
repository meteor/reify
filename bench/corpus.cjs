"use strict";

// Measure coverage on actual inputs. A successful shadow call alone is not
// evidence of native work: count the dispatcher delta for each file.
const assert = require("assert");
const { execFileSync } = require("child_process");
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const corpora = [["reify", root, "test/*.js"]];
if (process.env.METEOR_CHECKOUT) {
  const meteor = path.resolve(process.env.METEOR_CHECKOUT);
  corpora.push(["meteor", meteor, "packages/*.js"]);
  // The tool tests also track copies of third-party packages, including
  // a prebuilt Acorn distribution that throws in the JS reference.
  corpora.push(["tools", meteor, "tools/*.js", "npm-packages/*.js", ":!**/node_modules/**"]);
}
if (process.env.METEOR_EXAMPLES) {
  corpora.push(["examples", path.resolve(process.env.METEOR_EXAMPLES), "*.js"]);
}
const settings = [
  { topLevelAwait: false },
  { topLevelAwait: true, dynamicImport: true, generateLetDeclarations: true },
  { topLevelAwait: true, dynamicImport: "load", moduleAlias: "module1", avoidModernSyntax: true }
];

function measure(name, cwd, ...patterns) {
  const { compile } = require("../lib/compiler");
  const { stats } = require("../node/engine");
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const inputs = git("ls-files", "-z", "--", ...patterns).split("\0").filter(Boolean)
    .map(file => [file, fs.readFileSync(path.join(cwd, file), "utf8")]);
  assert(inputs.length);
  const sourceHash = createHash("sha256");
  for (const pair of inputs) sourceHash.update(JSON.stringify(pair));
  const hash = sourceHash.digest("hex");
  const rows = settings.map(options => {
    const output = createHash("sha256");
    const misses = {};
    let changed = 0, bytes = 0, accepted = 0, acceptedBytes = 0, errors = 0;
    for (const [file, source] of inputs) {
      const before = stats.accepted;
      const reasons = { ...stats.reasons };
      let result;
      try {
        result = compile(source, options);
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          error.message += ` (${file}, ${JSON.stringify(options)})`;
          throw error;
        }
        ++errors;
        output.update(JSON.stringify([file, error.name, error.message, error.loc]));
        continue;
      }
      output.update(JSON.stringify([file, result.code, result.identical]));
      // Reify may add a TLA or module-alias wrapper with identical:true.
      // Count only the module visitor's actual changes, in both arms.
      if (result.identical) continue;
      ++changed;
      bytes += Buffer.byteLength(source);
      if (stats.accepted > before) {
        ++accepted;
        acceptedBytes += Buffer.byteLength(source);
      } else if (process.env.REIFY_ENGINE !== "js") {
        const key = Object.keys(stats.reasons).find(k => stats.reasons[k] !== reasons[k]);
        assert(key, file);
        (misses[key] || (misses[key] = [])).push(file);
      }
    }
    return { options, changed, bytes, errors, digest: output.digest("hex"),
      accepted, acceptedBytes, misses };
  });
  return { name, node: process.version, files: inputs.length, hash, rows };
}

if (process.argv[2] === "--child") {
  console.log(JSON.stringify(corpora.map(args => measure(...args))));
} else {
  const run = mode => JSON.parse(execFileSync(process.execPath, [__filename, "--child"], {
    env: { ...process.env, REIFY_PARSER: "acorn", REIFY_ENGINE: mode },
    stdio: ["ignore", "pipe", "inherit"], timeout: 120000
  }));
  const reference = run("js");
  const candidate = run("shadow");
  assert.deepStrictEqual(run("auto"), candidate);
  candidate.forEach((corpus, i) => {
    assert.strictEqual(corpus.hash, reference[i].hash);
    corpus.rows.forEach((row, j) => {
      const expected = reference[i].rows[j];
      for (const key of ["digest", "changed", "bytes", "errors"]) {
        assert.strictEqual(row[key], expected[key], `${corpus.name}/${j}: ${key}`);
      }
      assert(row.accepted > 0, `No native transformations: ${corpus.name}`);
      if (corpus.name === "reify") {
        assert.strictEqual(row.errors, 0);
        assert.deepStrictEqual(row.misses, {}, "A Reify fixture fell back to JavaScript");
      }
    });
  });
  console.log(JSON.stringify(candidate, null, 2));
}
