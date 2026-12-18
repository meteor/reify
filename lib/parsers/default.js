"use strict";

const dynRequire = module.require ? module.require.bind(module) : __non_webpack_require__;

const REIFY_PARSER =
  typeof process === "object" && process !== null &&
  typeof process.env === "object" && process.env !== null &&
  process.env.REIFY_PARSER;

let builtin;
if (REIFY_PARSER === "acorn" ||
    REIFY_PARSER === "babel" ||
    REIFY_PARSER === "top-level") {
  builtin = require("./" + REIFY_PARSER + ".js");
  exports.parse = builtin.parse;
} else try {
  exports.parse = dynRequire(REIFY_PARSER);
} catch (e) {
  const acorn = dynRequire("./acorn.js");
  if (!REIFY_PARSER) builtin = acorn;
  exports.parse = acorn.parse;
}

exports.isDefault = function (parser) {
  if (!builtin || parser !== builtin) return false;
  const property = Object.getOwnPropertyDescriptor(exports, "parse");
  return !!property && builtin.isDefault(property.value);
};

exports.cacheKey = function () {
  return exports.isDefault(builtin)
    ? (REIFY_PARSER || "acorn") + "@" + builtin.version
    : null;
};
