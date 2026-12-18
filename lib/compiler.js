"use strict";

const dynRequire = module.require ? module.require.bind(module) : __non_webpack_require__;
const { get: getOption, isAcorn } = require("./options.js");

const AV = require("./assignment-visitor.js");
const FastPath = require("./fast-path.js");
const IEV = require("./import-export-visitor.js");

const assignmentVisitor = new AV;
const importExportVisitor = new IEV;

const codeOfPound = "#".charCodeAt(0);
const shebangRegExp = /^#!.*/;

const utils = require("./utils.js");
const node = typeof process === "object" && process && process.env &&
  process.versions && process.versions.node;
const mode = node && process.env.REIFY_ENGINE;
const enabled = mode === "auto" || mode === "shadow" || mode === "native-required";
let nativeEngine = enabled ? dynRequire("../node/engine.js") : null;
let loadingEngine = false;

function getEngine(options) {
  // Hosts can opt in without changing the environment of other compilers
  // or child processes. An explicit process-wide mode always wins.
  if (!enabled && !(node && !mode && options.native === true)) return null;
  if (nativeEngine || loadingEngine) return nativeEngine;
  // The host may have installed a hook that compiles the engine itself.
  loadingEngine = true;
  try {
    const engine = dynRequire("../node/engine.js");
    // If the host required the engine first, this hook is running inside
    // that require. Node returns unfinished exports until the hook returns.
    if (module.children && module.children.some(child =>
      child.exports === engine && !child.loaded)) return null;
    return nativeEngine = engine;
  } finally {
    loadingEngine = false;
  }
}

// Keep the fallback inside the parser boundary. A visitor or native compiler
// can also throw a SyntaxError, even after the input parsed successfully.
function parseSource(code, parse, options, native) {
  try {
    return parse(code);
  } catch (error) {
    if (!(error instanceof SyntaxError) || !Number.isInteger(error.pos) ||
        !isAcorn(parse)) throw error;
    if (native) {
      const mismatch = new Error("Reify native shadow mismatch");
      mismatch.cause = error;
      throw mismatch;
    }
    if (typeof options.onAcornSyntaxError !== "function") throw error;
    return options.onAcornSyntaxError(code, error);
  }
}

exports.compile = function (code, options) {
  options = Object.assign(Object.create(null), options);

  if (code.charCodeAt(0) === codeOfPound) {
    code = code.replace(shebangRegExp, "");
  }

  const result = {
    code,
    ast: null,
    identical: false
  };

  // Quickly scan the code to find all possible indexes of import or
  // export keywords, tolerating some false positives.
  options.topLevelAwait = getOption(options, "topLevelAwait");
  options.possibleIndexes = utils.findModuleIndexes(code, options.topLevelAwait);
  const mayHaveImportsOrExports = options.possibleIndexes.length > 0;

  const parse = getOption(options, "parse");
  if (getOption(options, "ast")) {
    result.ast = parseSource(code, parse, options);
  }

  options.moduleAlias = getOption(options, "moduleAlias");
  const engine = getEngine(options);

  if (
    ! mayHaveImportsOrExports &&
    options.moduleAlias === "module" &&
    getOption(options, "sourceType") !== "module"
  ) {
    // Let the caller know the result is no different from the input.
    if (engine) engine.unsupported("no-op");
    result.identical = true;
    return result;
  }

  const native = engine && engine.compile(code, options, parse);
  if (native && mode !== "shadow") return native;

  const ast = result.ast || parseSource(code, parse, options, native);
  const rootPath = new FastPath(ast);

  importExportVisitor.visit(rootPath, code, options);

  const magicString = importExportVisitor.magicString;
  result.identical = ! importExportVisitor.madeChanges;

  // An import-only module cannot modify a local export. Direct eval is
  // special even without exports, including when written with escapes.
  if (! result.identical && (result.ast || code.indexOf("eval") >= 0 ||
      code.indexOf("\\u") >= 0 || Object.keys(importExportVisitor.exportedLocalNames).length)) {
    assignmentVisitor.visit(rootPath, {
      exportedLocalNames: importExportVisitor.exportedLocalNames,
      magicString: magicString,
      modifyAST: importExportVisitor.modifyAST,
      moduleAlias: importExportVisitor.moduleAlias
    });
  }

  // Whether or not there were any changes, finalizeHoisting does some
  // important cleanup work, and should not be computationally expensive
  // when no changes need to be made.
  importExportVisitor.finalizeHoisting();

  result.code = magicString.toString();
  if (native && (native.code !== result.code || native.identical !== result.identical)) {
    throw new Error("Reify native shadow mismatch");
  }

  return result;
};

exports.compile.acceptsAcornFallback = true;

exports.transform = function (ast, options) {
  return dynRequire("./transform.js")(ast, options);
};

function makeUniqueId(prefix, source) {
  if (!prefix) return prefix;
  const boundary = /^\w+$/.test(prefix) ? "\\b" : "";
  const scanRegExp = new RegExp(boundary + utils.escapeRegExp(prefix) + "(\\d*)" + boundary, "g");
  let match, max = -1;

  while ((match = scanRegExp.exec(source))) {
    max = Math.max(max, +(match[1] || 0));
  }

  if (max >= 0) {
    return prefix + (max + 1);
  }

  return prefix;
}

exports.makeUniqueId = makeUniqueId;
