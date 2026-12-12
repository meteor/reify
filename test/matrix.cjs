"use strict";

const assert = require("assert");
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

require("./cache.cjs");

const reports = path.resolve(process.env.REIFY_REPORTS || "test/.reports", process.version);
fs.mkdirSync(reports, { recursive: true });

for (const parser of ["babel", "acorn"]) {
  for (const tla of ["false", "true"]) {
    for (const dir of [".cache", "node_modules/enabled/.reify-cache"]) {
      fs.rmSync(path.join(__dirname, dir), { recursive: true, force: true });
    }
    let cold;
    for (const state of ["cold", "warm"]) {
      const label = `${parser}-${tla}-${state}`;
      const inventory = path.join(reports, label + ".json");
      const env = {
        ...process.env,
        REIFY_PARSER: parser,
        REIFY_TLA: tla,
        REIFY_INVENTORY: inventory
      };
      if (env.NODE_V8_COVERAGE) {
        env.NODE_V8_COVERAGE = path.resolve(env.NODE_V8_COVERAGE, process.version, label);
      }

      console.log(process.version, label);
      fs.rmSync(inventory, { force: true });
      const child = spawnSync(process.execPath, [
        "--unhandled-rejections=strict", "--trace-warnings", "run.cjs"
      ], { cwd: __dirname, stdio: "inherit", env, timeout: 120000 });
      if (child.error) throw child.error;
      if (child.status !== 0) process.exit(child.status || 1);
      const tests = JSON.parse(fs.readFileSync(inventory));
      if (cold) {
        assert.deepStrictEqual(tests, cold, label);
      } else {
        cold = tests;
        assert(fs.readdirSync(path.join(__dirname, ".cache/path/for/tests")).length);
      }
    }
  }
}
