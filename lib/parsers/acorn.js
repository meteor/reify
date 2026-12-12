"use strict";

const Parser = require("acorn").Parser;

const acornExtensions = require("./acorn-extensions");

exports.options = {
  allowHashBang: true,
  allowImportExportEverywhere: true,
  allowReturnOutsideFunction: true,
  ecmaVersion: 13,
  sourceType: "module"
};

function parse(code) {
  const parser = new Parser(exports.options, code);
  acornExtensions.enableAll(parser);
  return parser.parse();
}

exports.parse = parse;

// JSON serialization drops callbacks such as onToken. Only the original
// data properties are safe to bypass, and inspecting them must not run a
// user's getters before Acorn does.
const originalOptions = exports.options;
const defaults = Object.assign({}, originalOptions);
const keys = Object.keys(defaults);
exports.isDefault = function (fn) {
  return fn === parse && exports.options === originalOptions &&
    Object.getPrototypeOf(originalOptions) === Object.prototype &&
    Object.getOwnPropertyNames(originalOptions).length === keys.length &&
    keys.every(key => {
      const property = Object.getOwnPropertyDescriptor(originalOptions, key);
      return property && property.value === defaults[key];
    });
};
