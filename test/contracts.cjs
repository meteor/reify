"use strict";

// Shared by the reference suite and the differential runner. Strings below
// are exact, including the spaces and line endings left by removed nodes.
const strict = '"use strict";';
const cases = [
  { id: "hashbang", source: "#!/usr/bin/node\nmodule.exports = 42;",
    code: "\nmodule.exports = 42;", identical: true },
  { id: "false positive", source: "/* export */ module.exports=1;",
    code: "/* export */ module.exports=1;", identical: true },
  { id: "constant", source: "export const x = 1;\r\n",
    code: strict + "module.export({x:()=>x},true);const x = 1;\r\n", native: true },
  { id: "astral", native: true, source: '\uFEFFexport const x="🌍";\r\n',
    code: strict + 'module.export({x:()=>x},true);\uFEFFconst x="🌍";\r\n' },
  { id: "directive", native: true, source: "'use strict'\nexport const x = 1;",
    code: "'use strict';module.export({x:()=>x},true);\nconst x = 1;" },
  { id: "setter names", source: 'import x, {a as v,b} from "m"; export const y=x;',
    code: strict + 'module.export({y:()=>y},true);var x,v,b;module.link("m",{default(v){x=v},a(_v){v=_v},b(v){b=v}},0); const y=x;',
    native: true },
  { id: "legacy", source: 'import x, {a as v,b} from "m"; export const y=x;',
    options: { avoidModernSyntax: true, generateLetDeclarations: true, enforceStrictMode: false },
    code: 'module.export({y:function(){return y}},true);var x,v,b;module.link("m",{default:function(v){x=v},a:function(_v){v=_v},b:function(v){b=v}},0); const y=x;',
    native: true },
  { id: "side effect", source: 'import "m";export const x=1;',
    code: strict + 'module.export({x:()=>x},true);module.link("m");const x=1;', native: true },
  { id: "live", source: "export let n = 0; export function inc(){return n++}",
    code: strict + 'module.export({n:()=>n,inc:()=>inc});let n = 0; function inc(){return module.runSetters(n++,["n"])}',
    trace: [0, 0, 1, 1, 2], native: true },
  { id: "shadow", native: true, source: 'export let n=1; function f(n){n++} eval("n++");',
    code: strict + 'module.export({n:()=>n});let n=1; function f(n){n++} module.runSetters(eval("n++"));' },
  { id: "pattern", native: true, source: "export let n=1; ({n} = {n: 2});",
    code: strict + 'module.export({n:()=>n});let n=1; (module.runSetters({n} = {n: 2},["n"]));' },
  { id: "nested", native: true, source: 'function f(){import * as ns from "x";return ns}',
    code: strict + 'function f(){var ns;module.link("x",{"*"(v){ns=v}},0);return ns}' },
  { id: "star", native: true, source: 'export * from "x";',
    code: strict + 'module.link("x",{"*":"*"},0);' },
  { id: "namespace", native: true, source: 'import * as ns from "x"; export {ns};',
    code: strict + 'module.export({ns:()=>ns});var ns;module.link("x",{"*"(v){ns=v}},0); ' },
  { id: "dynamic", native: true, source: 'export function f(){return import("a")}',
    options: { dynamicImport: true },
    code: strict + 'module.export({f:()=>f});function f(){return module.dynamicImport("a")}' },
  { id: "bad declaration", source: "export const =", error: ["SyntaxError", "Unexpected token (1:13)", 1, 13] },
  { id: "extensions", native: true, source: 'import foo, bar from "m";',
    code: strict + 'var foo,bar;module.link("m",{default(v){foo=bar=v}},0);',
    babel: { error: ["SyntaxError", 'Unexpected token, expected "{" (1:12)', 1, 12] } },
  { id: "flow", source: "export const n: number = 1;",
    error: ["SyntaxError", "Unexpected token (1:14)", 1, 14],
    babel: { code: strict + "module.export({n:()=>n},true);const n: number = 1;" } },
  { id: "jsx", source: "export const view = <div />;",
    error: ["SyntaxError", "Unexpected token (1:20)", 1, 20],
    babel: { code: strict + "module.export({view:()=>view},true);const view = <div />;" } },
  { id: "async", native: true, source: "export const y=await 1;", options: { topLevelAwait: true },
    code: '!module.wrapAsync(async function (module, __reifyWaitForDeps__, __reifyAsyncResult__) {"use strict"; try {module.export({y:()=>y},true);__reifyWaitForDeps__();const y=await 1;//*/\n__reifyAsyncResult__();} catch (_reifyError) { __reifyAsyncResult__(_reifyError); }}, { self: this, async: true });' }
];

function fixtures(parser) {
  const result = cases.map(test => {
    const overrides = parser === "babel" && test.babel;
    return {
      ...test, parser, status: test.babel ? "parser-specific" : "contract",
      native: parser === "acorn" && !!test.native,
      expected: overrides || test
    };
  });
  for (let seed = 0; seed < 64; ++seed) {
    const name = "mod" + seed;
    const legacy = !!(seed & 1);
    const letDecl = !!(seed & 2);
    const enforce = !!(seed & 4);
    const newline = seed & 8 ? "\r\n" : "\n";
    const prefix = seed & 16 ? "/*🌍*/" : "";
    const value = seed & 32 ? "x+1" : "x";
    const getter = legacy ? `function(){return ${name}}` : `()=>${name}`;
    const setter = legacy ? "x:function(v){x=v}" : "x(v){x=v}";
    const decl = letDecl && !legacy ? "let" : "var";
    result.push({
      id: `seed ${seed}`, parser, native: parser === "acorn", status: "contract",
      source: `${prefix}import {x} from './m${seed}';${newline}export const ${name}=${value};`,
      options: { avoidModernSyntax: legacy, generateLetDeclarations: letDecl, enforceStrictMode: enforce },
      expected: { code: (enforce ? strict : "") + `module.export({${name}:${getter}},true);` +
        `${decl} x;module.link('./m${seed}',{${setter}},0);${prefix}${newline}const ${name}=${value};` }
    });
  }
  return result;
}

function check(test, compile) {
  const assert = require("assert");
  const parse = require("../lib/parsers/" + test.parser).parse;
  const options = { topLevelAwait: false, ...test.options, parse };
  let result;
  try {
    result = compile(test.source, options);
  } catch (error) {
    if (!test.expected.error) throw error;
    const actual = [error.name, error.message, error.loc.line, error.loc.column];
    assert.deepStrictEqual(actual, test.expected.error, test.id);
    return { error: actual };
  }
  assert.deepStrictEqual(result, {
    code: test.expected.code, ast: null, identical: !!test.expected.identical
  }, test.id);
  if (test.trace) {
    const runtime = require("../lib/runtime");
    const mod = { id: "contract/" + test.parser + "/" + test.id, exports: {}, loaded: false };
    runtime.enable(mod);
    Function("module", result.code)(mod);
    mod.loaded = true;
    mod.runSetters();
    const exports = mod.exports;
    const trace = [exports.n, exports.inc(), exports.n, exports.inc(), exports.n];
    assert.deepStrictEqual(trace, test.trace);
    return { ...result, trace };
  }
  return result;
}

module.exports = { fixtures, check };
