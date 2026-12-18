"use strict";

const assert = require("assert");
const { execFileSync } = require("child_process");
const { fixtures, check } = require("./contracts.cjs");
const tests = ["acorn", "babel"].flatMap(fixtures);
const eligible = tests.filter(t => t.native);

// Exercise the actual native boundary. Even byte-equal JS fallback must
// fail these cases in native-required mode.
function transformations(compile) {
  const outputs = [];
  const sources = [
    "export let a, b; a=b++;",
    "let x=1;export {x,x as y};function f(x){x++;} x+=1;",
    "export let n; {n++;let n;} function f(){if (ok) {var n;} n++;} n++;",
    "export let n; for (let n of list) n++; try{}catch(n){++n;} n++;",
    "export let n; const f=function n(){return n++}; const g=({n})=>n++;",
    "export let n; class C{constructor(n){n++} set count(c){n=c}}",
    "export let n; class C{static{let n; n++; import x from 'm';}} n++;",
    "export async function collect(list){list.push(...await load());}",
    "export let n; (module?.runSetters)(n++);module.runSetters(n++);",
    "export let n; (eval)('n++'); (0,eval)('n++');",
    "export let {a=1,b,c:d}=src, [e,,f]=rest; [a,f]=[f,a];",
    "export let $=1, café=2, 名=3; café++; ++名; $++;",
    "import { x as v, x as _v } from 'm'; export {x as a,x as b} from 'z';",
    "import * as ns, { a, b as c }, other from 'm';",
    "export * as a, * as b from 'm';export def, {x} from 'z';",
    "export *\r\nfrom 'm'; export {default as x} from 'n';",
    "function f(){'use strict'\nimport x from 'm';return x} import y from 'n';",
    "export let x; function f(){import x from 'm'; x++;} x++;",
    "if(ok) import 'm'; else import 'n';",
    "switch(x){case 1: import v from 'v'; f(v);break;default:import 'm';}",
    "export default (one(), two());",
    "export default function fn(){};export {fn};fn=1;",
    "export default class Name {async run(){return await import('m')}};",
    "export default function () {return 1;};",
    "export default (class Foo {});",
    "export const x=`a\nb ${`nested ${x}`}`;",
    "export const x=/import|export/; export const y=(10+4) / 2;",
    "export const x={π:1}; export const y=obj.π;",
    "export const x=import(import('x'));",
    "export const x=import(await getPath());",
    "export const f=async()=>await import('m');",
    "export let x; import(x++);",
    "export const x=await import('m');",
    "import 'm'; export const x=(await __reifyWaitForDeps__())();",
    "import 'm'; await __reifyWaitForDeps__();"
  ];
  for (const source of sources) {
    for (const options of [
      {},
      { topLevelAwait: true, dynamicImport: true, generateLetDeclarations: true },
      { moduleAlias: "module1", avoidModernSyntax: true, dynamicImport: "load" },
      { topLevelAwait: true, dynamicImport: true, finalCompilationPass: false },
      { sourceType: "module", topLevelAwait: true, forceHasTopLevelAwait: true },
      { topLevelAwait: true, forceWrapForTopLevelAwait: true, enforceStrictMode: false }
    ]) {
      try {
        outputs.push(compile(source, options));
      } catch (error) {
        error.message += ` (${source}, ${JSON.stringify(options)})`;
        throw error;
      }
    }
  }
  outputs.push(compile("await run();", { topLevelAwait: true }));
  outputs.push(compile("run();", { sourceType: "module" }));
  return outputs;
}

function generated(compile) {
  const outputs = [];
  for (let seed = 0; seed < 512; ++seed) {
    const n = "value" + seed;
    const gap = [" ", "\r\n", "/* astral: 🌦 */", "\n"][seed % 4];
    const pre = seed & 4 ? "import 'effects';" : "";
    const inc = seed & 8 ? `++${n}` : `${n}--`;
    const statement = `export${gap}let ${n}=${seed};export function read(){return ${inc}}`;
    const source = pre + statement + (seed & 16 ? "\nexport const =" : "");
    try {
      const { code, identical } = compile(source, {
        avoidModernSyntax: !!(seed & 32), generateLetDeclarations: !!(seed & 64),
        enforceStrictMode: !!(seed & 128), topLevelAwait: !!(seed & 256)
      });
      assert(!(seed & 16), `Invalid seed accepted: ${seed}`);
      outputs.push([code, identical]);
    } catch (e) {
      if (!(seed & 16) || !(e instanceof SyntaxError)) throw e;
      outputs.push([e.name, e.message, e.loc.line, e.loc.column]);
    }
  }
  return outputs;
}

function child(mode, missing) {
  if (missing) {
    require("module")._extensions[".node"] = () => {
      throw Object.assign(new Error("missing test binding"), { code: "ERR_DLOPEN_FAILED" });
    };
  }
  const { compile, transform } = require("../lib/compiler");
  const stats = require("../node/engine").stats;
  const results = [];
  for (const test of mode === "native-required" ? eligible : tests) {
    const count = stats.accepted;
    const output = check(test, compile);
    if (mode !== "js" && !missing) {
      assert.strictEqual(stats.accepted - count, test.native ? 1 : 0, `${mode}/${test.id}`);
    }
    results.push({ id: test.id, parser: test.parser, output });
  }
  const source = "export const x=1;";
  const acorn = require("../lib/parsers/acorn").parse;
  const before = stats.accepted;
  const transforms = transformations(compile);
  if (mode !== "js" && !missing) assert.strictEqual(stats.accepted - before, transforms.length);
  const unexpected = () => assert.fail("unexpected parser fallback");
  assert.strictEqual(compile(source, { parse: acorn, onAcornSyntaxError: unexpected }).code,
    '"use strict";module.export({x:()=>x},true);const x=1;');
  assert.strictEqual(stats.accepted - before,
    missing || mode === "js" ? 0 : transforms.length + 1);
  if (mode === "native-required") {
    assert.throws(() => compile("export default 1;", { ast: true }), /Native compilation required: ast/);
    assert.throws(() => compile("export const =", { onAcornSyntaxError: unexpected }),
      /Native compilation required: parse/);
    return { results, stats, transforms };
  }

  const accepted = stats.accepted;
  const jsx = "export const x = <div />;";
  const babel = require("../lib/parsers/babel").parse;
  for (const ast of [false, true]) {
    let fallbacks = 0;
    const result = compile(jsx, { ast, parse: acorn, onAcornSyntaxError(text, error) {
      assert.strictEqual(text, jsx);
      assert(error instanceof SyntaxError);
      assert.strictEqual(error.pos, jsx.indexOf("<"));
      ++fallbacks;
      return babel(text);
    } });
    assert.strictEqual(fallbacks, 1);
    assert.strictEqual(result.code, compile(jsx, { ast, parse: babel }).code);
    assert.strictEqual(!!result.ast, ast);
  }
  const diagnostic = Object.assign(new SyntaxError("custom"), { pos: 0 });
  assert.throws(() => compile(jsx, {
    parse() { throw diagnostic; }, onAcornSyntaxError: unexpected
  }), error => error === diagnostic);
  assert.throws(() => compile(jsx, {
    parse: acorn, onAcornSyntaxError() { throw diagnostic; }
  }), error => error === diagnostic);
  let calls = 0;
  const parse = text => { ++calls; return acorn(text); };
  compile(source, { parse });
  assert.strictEqual(calls, 1, "Do not double-call a custom parser");
  const options = require("../lib/parsers/acorn").options;
  const tokens = [];
  options.onToken = token => tokens.push(token.type.label);
  try {
    compile(source);
    assert.deepStrictEqual(tokens, ["export", "const", "name", "=", "num", ";", "eof"]);
    assert.throws(() => compile(jsx, { parse: acorn, onAcornSyntaxError: unexpected }), SyntaxError);
    assert.strictEqual(require("../lib/options").cacheKey(), null);
  } finally {
    delete options.onToken;
  }
  const failure = new Error("custom");
  assert.throws(() => compile(source, { parse() { throw failure; } }), e => e === failure);
  const ast = acorn(source);
  const node = ast.body[0].declaration;
  const transformed = transform(ast, { parse: acorn, topLevelAwait: false });
  assert.strictEqual(transformed.ast, ast);
  assert(ast.body.includes(node));
  const spans = [node.start, node.end];
  assert.deepStrictEqual(spans, [7, 17]);
  const astResult = compile(source, { ast: true, parse: acorn });
  assert(astResult.ast.body.some(n => n.type === "VariableDeclaration"));
  const bypass = [
    compile("export const x='\ud800';"),
    compile("export const x='\udfff';"),
    compile("export let n=1; \\u006e++;"),
    compile("export let n; [...n]=list;"),
    compile("export let n; [...await f()];", { topLevelAwait: true }),
    compile("export let n; if(true) import x from 'x';n++;"),
    compile("export class Private { #field = 1; }"),
    compile("if (ok) {export const x=1;}"),
    compile("export const n=" + "(".repeat(65) + "0" + ")".repeat(65))
  ];
  for (const invalid of [
    "export * as default from 'm';", "export default from 'm';",
    "export const a=this.#unknown;", "export const x=import('m',{});",
    "export const x=new import('m');",
    "export default function f(){} x;", "export const a=1; function f(){return import x from 'm';}"
  ]) {
    assert.throws(() => compile(invalid), error => {
      assert(error instanceof SyntaxError, invalid);
      bypass.push([error.name, error.message, error.loc.line, error.loc.column]);
      return true;
    });
  }
  // Reify tolerates some recoverable regexp errors. Preserve the selected
  // parser's result even when its tokenizer detects a bad pattern.
  bypass.push(compile("export const re=/(/;"));
  // U+1E4D0 was added in Unicode 15. SWC accepts it but the locked
  // Acorn rejects it even as a property key. Keep its exact diagnostic.
  for (const [source, column] of [
    ["export const x=obj.\u{1e4d0};", 19],
    ["export const x={\u{1e4d0}:1};", 16]
  ]) {
    assert.throws(() => compile(source), error => {
      assert(error instanceof SyntaxError);
      assert.strictEqual(error.message, `Unexpected character '\u{1e4d0}' (1:${column})`);
      bypass.push([error.name, error.message, error.loc.line, error.loc.column]);
      return true;
    });
  }
  assert.strictEqual(stats.accepted, accepted);
  const seeds = generated(compile);
  if (!missing && mode !== "js") assert.strictEqual(stats.accepted - accepted, 256);
  if (missing || mode === "js") assert.strictEqual(stats.accepted, 0);
  if (missing) assert(stats.reasons.binding);
  return { results, stats, spans, bypass, seeds, transforms };
}

function run(mode, missing = false) {
  const raw = execFileSync(process.execPath, [
    "--unhandled-rejections=strict", "--max-old-space-size=192", __filename, "--child"
  ], {
    env: { ...process.env, REIFY_ENGINE: mode, REIFY_PARSER: "acorn", REIFY_TLA: "false",
      SIMULATE_MISSING: missing ? "1" : "0" },
    encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"]
  });
  const { stats, ...result } = JSON.parse(raw);
  console.log(mode, missing ? "missing" : "loaded", result.results.length, stats);
  return result;
}

if (process.argv[2] === "--child") {
  console.log(JSON.stringify(child(process.env.REIFY_ENGINE, process.env.SIMULATE_MISSING === "1")));
} else {
  const reference = run("js");
  assert.deepStrictEqual(run("js"), reference, "Unstable reference");
  assert.deepStrictEqual(run("auto", true), reference);
  assert.deepStrictEqual(run("shadow"), reference);
  assert.deepStrictEqual(run("auto"), reference);
  assert(eligible.length);
  assert.deepStrictEqual(run("native-required"), {
    results: reference.results.filter((r, i) => tests[i].native),
    transforms: reference.transforms
  });
}
