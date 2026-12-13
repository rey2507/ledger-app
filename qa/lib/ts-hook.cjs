/**
 * A CommonJS require hook for the app's TypeScript sources.
 *
 * The security tests need to call the *real* posting engine and query layer
 * against a disposable database. Node cannot resolve extensionless relative
 * imports in TS, so each `.ts` file is transpiled with the project's own
 * TypeScript install before being handed to Node's loader.
 */
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const ROOT = path.resolve(__dirname, "..", "..");

function compile(module, filename) {
  const source = fs.readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      isolatedModules: true,
    },
  });
  module._compile(outputText, filename);
}

require.extensions[".ts"] = compile;

/*
 * `server-only` is a build-time marker: its `react-server` export condition is
 * empty, and outside a React Server Components bundler it throws. These tests
 * run plain Node against the real modules, so the marker is satisfied here and
 * the boundary itself is enforced by `scripts/architecture.mjs` and by
 * `next build`. Nothing else is stubbed.
 */
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveFilename(request, parent, isMain, options) {
  if (typeof request === "string" && request.startsWith("@/")) {
    return originalResolve.call(
      this,
      path.join(ROOT, "src", request.slice(2)),
      parent,
      isMain,
      options,
    );
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

module.exports = { ROOT };
