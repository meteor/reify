"use strict";

const assert = require("assert");
const fs = require("fs");
const Mocha = require("mocha");
const mocha = new Mocha({ reporter: "dot", failZero: true, forbidOnly: true });
if (process.env.MOCHA_GREP) mocha.grep(new RegExp(process.env.MOCHA_GREP));

// Use the CommonJS hook even on Node versions which detect ESM automatically.
// The Mocha CLI also pulls in an extensionless yargs entry on newer Node.
require("../node");

async function run() {
  mocha.suite.emit("pre-require", global, __filename, mocha);
  const suites = await require("./tests.js");
  assert.strictEqual(suites.registrationComplete, true);
  for (const name of fs.readdirSync(__dirname).filter(n => n.endsWith("-tests.js"))) {
    assert(require.cache[require.resolve("./" + name)], `Missing suite: ${name}`);
  }
  const groups = mocha.suite.suites.map(s => s.title);
  assert.deepStrictEqual(groups, [
    "import declarations", "export declarations", "module.runSetters", "parent setters",
    "spec compliance", "built-in modules", "sealed module.exports objects",
    "exceptional imports", "object-like module.exports", "setEsModule",
    "compiler", "output", "file extension", "compiler.transform", "top level await",
    ...(process.env.REIFY_TLA === "true" ? [] : ["disabled top level await"]),
    "reify/plugins/babel", "Node REPL", "hoisted function declarations"
  ]);
  for (const suite of mocha.suite.suites) assert(suite.total(), suite.title);

  const inventory = [];
  mocha.suite.eachTest(test => {
    inventory.push({ title: test.fullTitle(), pending: test.isPending() });
  });
  assert.strictEqual(new Set(inventory.map(test => test.title)).size, inventory.length,
    "Duplicate test titles");
  if (process.env.REIFY_INVENTORY) {
    fs.writeFileSync(process.env.REIFY_INVENTORY, JSON.stringify(inventory, null, 2));
  }
  mocha.run(failures => {
    process.exitCode = failures ? 1 : 0;
    if (process.env.REIFY_EXPECT_NATIVE === "1") {
      const { stats } = require("../node/engine");
      console.log("Native:", JSON.stringify(stats));
      // Some tests explicitly select Acorn even in a Babel cell. The
      // differential suite verifies the parser of each individual call.
      if (process.env.REIFY_PARSER === "acorn" && !stats.accepted) {
        console.error("Expected at least one native compilation in this Acorn cell");
        process.exitCode = 1;
      }
    }
  });
}

// A pending registration Promise by itself does not keep Node alive.
process.exitCode = 1;
run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
