"use strict";

// Only loaded explicitly on Node. Keep both the binding and this module
// outside the browser/runtime dependency graph.
const options = require("../lib/options.js");
const get = options.get;
// Each wrapper only loads the addon built for the same release.
const version = require("../package.json").version;
const mode = process.env.REIFY_ENGINE;
let binding;
let loadFailure;
const stats = { attempts: 0, accepted: 0, bytes: 0, reasons: Object.create(null) };
exports.stats = stats;
exports.revision = version;
exports.mode = mode;

function platformPackage() {
  const os = process.platform;
  const cpu = process.arch;
  if ((cpu !== "x64" && cpu !== "arm64") ||
      (os !== "darwin" && os !== "linux" && !(os === "win32" && cpu === "x64"))) {
    return null;
  }
  if (os === "linux" && !(process.report && process.report.getReport().header.glibcVersionRuntime)) {
    return null;
  }
  return "@meteorjs/reify-native-" + os + "-" + cpu + (os === "linux" ? "-gnu" : "");
}
exports.platformPackage = platformPackage;

function load() {
  // Set a sentinel before require: Meteor may compile the loader's dependencies.
  binding = null;
  if (parseInt(process.versions.node, 10) < 14 || !(Number(process.versions.napi) >= 6)) return;
  const pkg = platformPackage();
  if (!pkg) return;
  try {
    if (require("fs").existsSync(require("path").join(__dirname, "../native/reify.node"))) {
      binding = module.require("../native/reify.node");
    } else if (module.require(pkg + "/package.json").version === version) {
      binding = module.require(pkg);
    }
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND" && error.code !== "ERR_DLOPEN_FAILED" &&
        error.code !== "ERR_DLOPEN_DISABLED") throw error;
  }
}

function unsupported(reason) {
  stats.reasons[reason] = (stats.reasons[reason] || 0) + 1;
  if (mode === "native-required") throw new Error("Native compilation required: " + reason);
  return null;
}
exports.unsupported = unsupported;

function validString(code) {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(code);
}

// Reuse the compiler's keyword offsets. Declarations may follow statements,
// directives or comments. A miss selects JS, never a successful no-op.
function candidate(code, opts, dynamic) {
  const indexes = opts.possibleIndexes;
  for (let i = 0; i < indexes.length; ++i) {
    const start = indexes[i];
    if (code.startsWith("await", start)) return true;
    let end = start + 6;
    while (/\s/.test(code.charAt(end))) ++end;
    const next = code.charAt(end);
    if (next === "*" && code.charAt(end + 1) === "/") continue;
    if (next === "{" || next === "*" || next === "/") return true;
    if (end > start + 6 && /[\w$]/.test(next)) return true;
    if (code.startsWith("import", start) &&
        (next === "'" || next === '"' || (dynamic && next === "("))) return true;
  }
  return false;
}

function validTokens(literals, type) {
  const acorn = require("acorn");
  try {
    return literals.every(text => {
      const token = acorn.tokenizer(text, { ecmaVersion: 13 }).getToken();
      return token.type === acorn.tokTypes[type] && token.end === text.length;
    });
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

exports.compile = function (code, opts, parse) {
  // Once the addon is unavailable, skip native checks on later inputs.
  // Keep per-input diagnostics in strict mode and rethrow real load failures
  // at the usual boundary, after checking whether the caller can use Rust.
  if (binding === null && !loadFailure && mode !== "native-required") {
    return unsupported("binding");
  }
  if (get(opts, "ast")) return unsupported("ast");
  if (typeof code !== "string" || code.length > 262144) return unsupported("input");
  const dynamic = get(opts, "dynamicImport");
  const dynamicImport = !dynamic ? "" : typeof dynamic === "string" ? dynamic : "dynamicImport";
  const alias = opts.moduleAlias;
  const moduleSource = get(opts, "sourceType") === "module";
  const forceWrap = get(opts, "forceWrapForTopLevelAwait");
  const forceAwait = get(opts, "forceHasTopLevelAwait");
  const identifier = /^[a-zA-Z_$][\w$]{0,127}$/;
  if (typeof alias !== "string" || !identifier.test(alias) ||
      (dynamicImport && !identifier.test(dynamicImport)) ||
      typeof forceWrap !== "boolean" || typeof forceAwait !== "boolean" ||
      (forceWrap && !opts.topLevelAwait && code.includes("await"))) return unsupported("options");
  if (alias === "module" && !moduleSource && !forceWrap && !forceAwait &&
      !candidate(code, opts, dynamicImport)) return unsupported("keywords");
  if (!options.isAcorn(parse)) return unsupported("parser");
  if (!validString(code)) return unsupported("encoding");
  if (binding === undefined) {
    try {
      load();
    } catch (error) {
      // The recursion sentinel must not turn a failed initialization into
      // an ordinary refusal on the next call. Do not initialize twice.
      loadFailure = { error };
    }
  }
  if (loadFailure) throw loadFailure.error;
  if (!binding || typeof binding.compileModule !== "function") return unsupported("binding");
  ++stats.attempts;
  const result = binding.compileModule(code, {
    strict: !!get(opts, "enforceStrictMode"),
    generateLet: !!get(opts, "generateLetDeclarations"),
    legacy: !!get(opts, "avoidModernSyntax"),
    alias, dynamicImport, module: moduleSource, topLevelAwait: !!opts.topLevelAwait,
    forceWrap, forceAwait, finalPass: !!get(opts, "finalCompilationPass")
  });
  if (result.unsupported) return unsupported(result.unsupported);
  if (result.regexps && !validTokens(result.regexps, "regexp")) return unsupported("regexp");
  if (result.identifiers && !validTokens(result.identifiers, "name")) return unsupported("identifier");
  if (typeof result.code !== "string" || typeof result.identical !== "boolean") {
    throw new Error("Invalid native compiler result");
  }
  ++stats.accepted;
  stats.bytes += Buffer.byteLength(code);
  return { code: result.code, ast: null, identical: result.identical };
};
