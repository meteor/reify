"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const name = { darwin: "libreify_native.dylib", linux: "libreify_native.so",
  win32: "reify_native.dll" }[process.platform];
if (!name) throw new Error("Unsupported platform");
execFileSync("cargo", ["build", "--release", "--locked"], { cwd: __dirname, stdio: "inherit" });
const dir = process.env.CARGO_TARGET_DIR || path.join(__dirname, "target");
fs.copyFileSync(path.join(dir, "release", name), path.join(__dirname, "reify.node"));
