"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const engine = require("../node/engine");
const pkg = require("../package.json");
const name = engine.platformPackage();
if (!name) throw new Error("Unsupported platform");
if (pkg.optionalDependencies[name] !== engine.revision) {
  throw new Error(`Expected ${name}@${engine.revision} in optionalDependencies`);
}
const stage = fs.mkdtempSync(path.join(require("os").tmpdir(), "reify-native-"));
try {
  fs.copyFileSync(path.join(__dirname, "reify.node"), path.join(stage, "reify.node"));
  fs.copyFileSync(path.join(__dirname, "../LICENSE"), path.join(stage, "LICENSE"));
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
    name, version: engine.revision, main: "reify.node", license: pkg.license,
    description: `Optional native compiler for ${pkg.name} on ${process.platform} ${process.arch}`,
    repository: pkg.repository, publishConfig: pkg.publishConfig,
    os: [process.platform], cpu: [process.arch],
    libc: process.platform === "linux" ? ["glibc"] : undefined,
    engines: { node: ">=14" }
  }, null, 2));
  const npm = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ["npm"];
  execFileSync(npm[0], [...npm.slice(1), "pack", stage, "--ignore-scripts", "--pack-destination",
    path.resolve(process.argv[2] || ".")], { stdio: "inherit" });
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
