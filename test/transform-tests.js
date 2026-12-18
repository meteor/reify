import assert from "assert";
import { relative, sep } from "path";
import {
  compile,
  transform,
  makeUniqueId,
} from "../lib/compiler.js";
import { files } from "./all-files.js";

// A transform without source text reconstructs module strings with
// JSON.stringify. Their quotes and positions within *generated* snippets
// can differ. Compare node kinds, values and order, including private names
// that the pinned Recast printer cannot print.
function structure(ast) {
  return JSON.parse(JSON.stringify(ast, (key, value) => {
    if (!["start", "end", "loc", "raw", "extra"].includes(key)) return value;
  }));
}

describe("compiler.transform", () => {
  function check(options) {
    Object.keys(files).forEach(function (absPath) {
      if (typeof options.reject === "function" &&
          options.reject(relative(__dirname, absPath).split(sep).join("/"))) {
        return;
      }

      const code = files[absPath];
      const ast = options.parse(code);

      options.moduleAlias = makeUniqueId("module", code);

      const result = transform(ast, options);
      assert.strictEqual(result.ast, ast);
      assert.strictEqual(result.visitor.madeChanges, !result.identical);

      assert.deepStrictEqual(
        structure(compile(code, options).ast),
        structure(ast),
        "Transform mismatch for " + absPath
      );
    });
  }

  it("gives the same results as compile with @babel/parser", () => {
    check({
      ast: true,
      parse: require("../lib/parsers/babel.js").parse,
      reject: (relPath) => {
        return relPath === "export/extensions.js" ||
               relPath === "import/extensions.js" ||
               relPath.startsWith("output/export-multi-namespace/");
      }
    });
  }).timeout(15000);

  it("gives the same results as compile with acorn", () => {
    check({
      ast: true,
      parse: require("../lib/parsers/acorn.js").parse
    });
  }).timeout(15000);

  it("preserves input nodes and produces one async completion on success", () => {
    const parse = require("../lib/parsers/babel").parse;
    const ast = parse("export const value = await 1;");
    const declaration = ast.program.body[0].declaration;
    const { visitor } = transform(ast, { parse, topLevelAwait: true });
    assert(visitor.hasTopLevelAwait && visitor.wrapForTopLevelAwait);
    const fn = ast.program.body[0].expression.argument.arguments[0];
    assert.deepStrictEqual(fn.body.body.map(s => s.type), ["ExpressionStatement", "TryStatement"]);
    const body = fn.body.body[1].block.body;
    assert(body.includes(declaration));
    assert.strictEqual(body[body.length - 1].expression.callee.name, fn.params[2].name);
  });
});
