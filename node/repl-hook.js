"use strict";

const utils = require("./utils.js");

const dynModule = module.parent ? module : __non_webpack_module__;
const rootModule = utils.getRootModule(dynModule);

if (utils.isREPL(rootModule)) {
  // Enable import and export statements in the default Node REPL.
  // Custom REPLs can still define their own eval functions that circumvent this
  // compilation step, but that's a feature, not a drawback.
  const compile = require("./caching-compiler.js").compile;
  const runtime = require("../lib/runtime");
  const wrapper = require("./wrapper.js");

  function transform(code, pkgInfo) {
    const cacheFilename = utils.getCacheFileName(null, code, pkgInfo);
    const cacheValue = cacheFilename === null ? void 0 : pkgInfo.cache[cacheFilename];
    return typeof cacheValue === "string"
      ? cacheValue
      : compile(code, { cacheFilename, pkgInfo });
  }

  if (parseInt(process.versions.node, 10) >= 18) {
    // Recent Node releases call an internal script constructor. Intercept
    // the running REPL and future default evaluators at the public boundary.
    const repl = require("repl");
    const install = function (server) {
      if (!server) return;
      wrapper.add(server, "eval", transform);
      wrapper.manage(server, "eval", function (evaluate, code, context, file, done) {
        const pkgInfo = utils.getPkgInfo();
        const wrap = wrapper.find(server, "eval", pkgInfo.range);
        try {
          code = wrap(code, pkgInfo);
        } catch (error) {
          // Let Node handle incomplete input, including Recoverable errors.
          if (!(error instanceof SyntaxError)) return done(error);
        }
        return evaluate.call(this, code, context, file, done);
      });
    };
    install(repl.repl);
    wrapper.manage(repl, "start", function (start, options) {
      const server = start.apply(this, Array.prototype.slice.call(arguments, 1));
      if (!options || !options.eval) install(server);
      return server;
    });
  } else {
    const vm = require("vm");
    wrapper.manage(vm, "createScript", function (func, code, options) {
      const pkgInfo = utils.getPkgInfo();
      const wrap = wrapper.find(vm, "createScript", pkgInfo.range);
      return wrap.call(this, func, pkgInfo, code, options);
    });
    wrapper.add(vm, "createScript", function (func, pkgInfo, code, options) {
      return func.call(this, transform(code, pkgInfo), options);
    });
  }

  runtime.enable(rootModule);
}
