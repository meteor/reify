"use strict";

// Capture the original data properties, including Babel's nested plugin
// options. JSON serialization would miss callbacks and invoke user getters.
function unchanged(object) {
  const proto = Object.getPrototypeOf(object);
  const keys = Object.getOwnPropertyNames(object);
  const checks = keys.map(key => {
    const value = object[key];
    const nested = value && typeof value === "object" && unchanged(value);
    return () => {
      const property = Object.getOwnPropertyDescriptor(object, key);
      return property && property.value === value && (!nested || nested());
    };
  });
  return () => Object.getPrototypeOf(object) === proto &&
    Object.getOwnPropertyNames(object).length === keys.length &&
    checks.every(check => check());
}

module.exports = function (parser) {
  const parse = parser.parse;
  const options = parser.options;
  const check = unchanged(options);
  return fn => {
    if (fn !== parse) return false;
    const property = Object.getOwnPropertyDescriptor(parser, "options");
    return !!property && property.value === options && check();
  };
};
