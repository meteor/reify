import { join, relative, sep } from "path";

import {
  readdirSync,
  readFileSync,
  statSync,
} from "fs";

export const files = Object.create(null);

function walk(dir) {
  readdirSync(dir).forEach((item) => {
    const absPath = join(dir, item);
    const stat = statSync(absPath);
    if (stat.isDirectory()) {
      if (item === ".cache" || item === ".reify-cache" || item === ".reports") {
        return;
      }
      walk(absPath);
    } else if (stat.isFile()) {
      // Ignore non-.js files.
      if (! /\.js$/.test(item)) {
        return;
      }

      // Use the same fixture names in test filters and reports on every OS.
      const name = relative(__dirname, absPath).split(sep).join("/");
      files[name] = readFileSync(absPath, "utf8");
    }
  });
}

walk(__dirname);
