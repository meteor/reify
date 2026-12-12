"use strict";

// Use a separately installed c8 so coverage tooling doesn't raise the Node
// floor of the package or change its parser dependencies.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const root = path.resolve(process.argv[2]);
const dest = path.resolve(process.argv[3] || "coverage");
const all = fs.mkdtempSync(path.join(require("os").tmpdir(), "reify-coverage-"));
function report(name, dir) {
  const out = path.join(dest, name);
  execFileSync("c8", [
    "report", "--temp-directory", dir, "--reports-dir", out, "--all",
    ...["lib", "node", "plugins", "repl"].flatMap(d => ["--include", `${d}/**/*.js`]),
    "-r", "json-summary", "-r", "json", "-r", "text"
  ]);
  const summary = JSON.parse(fs.readFileSync(path.join(out, "coverage-summary.json"))).total;
  if (!summary.lines.covered) throw new Error("Empty coverage: " + name);
  console.log(name, summary.lines.pct, summary.functions.pct, summary.branches.pct);
}
try {
  for (const parser of ["babel", "acorn"]) {
    for (const tla of ["false", "true"]) {
      for (const cache of ["cold", "warm"]) {
        const name = [parser, tla, cache].join("-");
        const dir = path.join(root, name);
        for (const file of fs.readdirSync(dir).filter(f => f.endsWith(".json"))) {
          fs.copyFileSync(path.join(dir, file), path.join(all, name + "-" + file));
        }
        report(name, dir);
      }
    }
  }
  report("all", all);
} finally {
  fs.rmSync(all, { recursive: true, force: true });
}
