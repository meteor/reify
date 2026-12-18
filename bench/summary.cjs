"use strict";

const fs = require("fs");
const assert = require("assert");
const rows = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map(line => JSON.parse(line));
const quantile = (xs, q) => xs.slice().sort((a, b) => a - b)[Math.ceil(q * xs.length) - 1];
const median = xs => quantile(xs, .5);

// Resample complete pairs, not independent samples from the two arms.
function interval(xs) {
  let seed = 0x5eed;
  const values = Array.from({ length: 5000 }, () => median(xs.map(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return xs[Math.floor(seed / 4294967296 * xs.length)];
  })));
  return [quantile(values, .025), quantile(values, .975)];
}

for (const name of new Set(rows.map(r => r.name))) {
  const group = rows.filter(r => r.name === name);
  const baseline = group.filter(r => r.arm === (process.argv[3] || "js"));
  assert(baseline.length, `Missing baseline: ${name}`);
  const pairs = new Set(baseline.map(r => r.pair));
  assert.strictEqual(pairs.size, baseline.length, `Duplicate baseline pair: ${name}`);
  for (const arm of new Set(group.map(r => r.arm))) {
    const data = group.filter(r => r.arm === arm);
    const wall = data.map(r => r.wallMs);
    const paired = new Map(data.map(r => [r.pair, r.wallMs]));
    assert.strictEqual(paired.size, data.length, `Duplicate pair: ${name}/${arm}`);
    assert(wall.every(v => Number.isFinite(v) && v > 0), `Invalid duration: ${name}/${arm}`);
    if (pairs.size) assert.deepStrictEqual(new Set(paired.keys()), pairs, `Incomplete pairs: ${name}/${arm}`);
    const delta = baseline.map(b => 100 * (1 - paired.get(b.pair) / b.wallMs));
    const rss = new Map(data.map(r => [r.pair, r.rssKiB]));
    const memory = baseline.every(b => b.rssKiB > 0 && rss.get(b.pair) > 0)
      ? baseline.map(b => 100 * (1 - rss.get(b.pair) / b.rssKiB)) : [];
    console.log(JSON.stringify({
      name, arm, n: data.length, medianMs: median(wall), rangeMs: [Math.min(...wall), Math.max(...wall)],
      p95Ms: wall.length >= 30 ? quantile(wall, .95) : undefined,
      cpuMs: median(data.map(r => r.cpuMs)),
      rssMiB: data[0].rssKiB ? median(data.map(r => r.rssKiB)) / 1024 : undefined,
      rssImprovementPct: memory.length ? median(memory) : undefined,
      rssCi95: memory.length >= 10 ? interval(memory) : undefined,
      treeMiB: data[0].treeKiB ? median(data.map(r => r.treeKiB)) / 1024 : undefined,
      improvementPct: delta.length ? median(delta) : undefined,
      ci95: delta.length >= 10 ? interval(delta) : undefined
    }, (k, v) => typeof v === "number" ? +v.toFixed(3) : v));
  }
}
