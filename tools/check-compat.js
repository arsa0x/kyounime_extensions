#!/usr/bin/env node

// Static compatibility checks for code that will run inside KyouNime's
// QuickJS runtime. This is a guardrail, not a security sandbox.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.dirname(fileURLToPath(import.meta.url)).replace(/[/\\]tools$/, "");
const TYPE_ALIASES = new Set(["@api", "@extension", "@kyounime"]);

const FORBIDDEN_GLOBALS = new Map([
  // Node.js globals and CommonJS.
  ["process", "Node.js process API is unavailable in QuickJS."],
  ["Buffer", "Node.js Buffer is unavailable in QuickJS."],
  ["__dirname", "CommonJS __dirname is unavailable in ESM."],
  ["__filename", "CommonJS __filename is unavailable in ESM."],
  ["require", "CommonJS require() is unavailable; use local ESM imports."],
  ["module", "CommonJS module is unavailable in ESM."],
  ["exports", "CommonJS exports is unavailable in ESM."],
  ["global", "Node.js global is unavailable in QuickJS."],
  ["setImmediate", "Node.js timers are unavailable in the extension runtime."],
  ["clearImmediate", "Node.js timers are unavailable in the extension runtime."],
  ["NodeJS", "Node.js type declarations are not part of the extension API."],
  ["__DEV__", "This build-time global is not provided by the extension runtime."],

  // Browser APIs. The extension runtime is not a browser.
  ["window", "Browser window is unavailable in QuickJS."],
  ["document", "Browser document is unavailable; use the host-provided Document parser."],
  ["navigator", "Browser navigator is unavailable in QuickJS."],
  ["location", "Browser location is unavailable in QuickJS."],
  ["history", "Browser history is unavailable in QuickJS."],
  ["localStorage", "Browser localStorage is unavailable in QuickJS."],
  ["sessionStorage", "Browser sessionStorage is unavailable in QuickJS."],
  ["indexedDB", "Browser IndexedDB is unavailable in QuickJS."],
  ["caches", "Browser Cache API is unavailable in QuickJS."],
  ["self", "Browser worker/window self is unavailable in QuickJS."],
  ["frames", "Browser frames are unavailable in QuickJS."],
  ["parent", "Browser parent window is unavailable in QuickJS."],
  ["top", "Browser top window is unavailable in QuickJS."],
  ["opener", "Browser window opener is unavailable in QuickJS."],
  ["HTMLElement", "Browser DOM types and constructors are unavailable."],
  ["Node", "Browser DOM Node is unavailable; use the host HTML parser."],
  ["NodeList", "Browser DOM NodeList is unavailable."],
  ["HTMLCollection", "Browser DOM collections are unavailable."],
  ["DOMParser", "Browser DOMParser is unavailable; use the host Document parser."],
  ["XMLHttpRequest", "Browser XMLHttpRequest is unavailable; use the host Http API."],
  ["WebSocket", "Browser WebSocket is unavailable in QuickJS."],
  ["EventSource", "Browser EventSource is unavailable in QuickJS."],
  ["MutationObserver", "Browser MutationObserver is unavailable in QuickJS."],
  ["IntersectionObserver", "Browser IntersectionObserver is unavailable in QuickJS."],
  ["ResizeObserver", "Browser ResizeObserver is unavailable in QuickJS."],
  ["requestAnimationFrame", "Browser animation APIs are unavailable in QuickJS."],
  ["cancelAnimationFrame", "Browser animation APIs are unavailable in QuickJS."],
  ["alert", "Browser dialogs are unavailable in QuickJS."],
  ["confirm", "Browser dialogs are unavailable in QuickJS."],
  ["prompt", "Browser dialogs are unavailable in QuickJS."],
  ["screen", "Browser screen API is unavailable in QuickJS."],
  ["customElements", "Browser custom elements are unavailable in QuickJS."],
  ["performance", "The browser performance API is not part of the extension host API."],
  ["fetch", "Use the host-provided Http API instead of fetch()."],
  ["Request", "The Fetch API is unavailable; use the host-provided Http API."],
  ["Response", "The Fetch API is unavailable; use the host-provided Http API."],
  ["Headers", "The Fetch API is unavailable; use the host-provided Http API."],
  ["AbortController", "AbortController is not part of the extension host API."],
  ["URL", "URL is not part of the declared QuickJS host API; construct URLs as strings."],
  ["URLSearchParams", "URLSearchParams is not part of the declared QuickJS host API."],
  ["TextEncoder", "TextEncoder is not part of the declared QuickJS host API."],
  ["TextDecoder", "TextDecoder is not part of the declared QuickJS host API."],
  ["crypto", "Web Crypto / Node crypto is not part of the extension host API."],
  ["console", "console is not guaranteed by the extension runtime."],
  ["setTimeout", "Timers are not part of the extension host API."],
  ["clearTimeout", "Timers are not part of the extension host API."],
  ["setInterval", "Timers are not part of the extension host API."],
  ["clearInterval", "Timers are not part of the extension host API."],

  // Dynamic code evaluation can bypass static compatibility checks.
  ["eval", "Dynamic code evaluation is not allowed in extensions."],
  ["Function", "The Function constructor is not allowed in extensions."],
]);

const TYPE_ONLY_HOST_GLOBALS = new Set(["Element", "HttpResponse"]);
const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".ts"]);

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
}

function normalize(file) {
  return path.resolve(file);
}

function readCompilerOptions(projectRoot) {
  const configPath = path.join(projectRoot, "tsconfig.json");
  if (!fs.existsSync(configPath)) {
    return {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true,
      checkJs: false,
      noEmit: true,
      skipLibCheck: true,
    };
  }

  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  }
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, projectRoot);
  if (parsed.errors.length) {
    throw new Error(parsed.errors.map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n")).join("\n"));
  }
  return parsed.options;
}

function collectRoots(projectRoot) {
  const roots = [];
  const extensions = path.join(projectRoot, "extensions");
  if (fs.existsSync(extensions)) {
    for (const entry of fs.readdirSync(extensions, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const dir = path.join(extensions, entry.name);
        if (fs.existsSync(path.join(dir, "manifest.json"))) roots.push(dir);
      }
    }
  }

  for (const name of ["js", "ts"]) {
    const dir = path.join(projectRoot, "templates", name);
    if (fs.existsSync(dir)) roots.push(dir);
  }
  return roots.sort();
}

function collectSourceFiles(root, diagnostics) {
  const files = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === "node_modules") {
          diagnostics.push({
            file: fullPath,
            line: 1,
            column: 1,
            message: "node_modules directories are not supported inside an extension. Runtime npm dependencies cannot run in QuickJS.",
          });
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        files.push(normalize(fullPath));
      } else if (entry.isFile() && entry.name === "package.json") {
        try {
          const pkg = JSON.parse(fs.readFileSync(fullPath, "utf8"));
          for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
            if (pkg[field] && Object.keys(pkg[field]).length > 0) {
              diagnostics.push({
                file: fullPath,
                line: 1,
                column: 1,
                message: `extension package.json must not declare runtime "${field}"; external npm dependencies are unsupported.`,
              });
            }
          }
        } catch (error) {
          diagnostics.push({
            file: fullPath,
            line: 1,
            column: 1,
            message: `could not read extension package.json: ${error.message}`,
          });
        }
      }
    }
  }

  walk(root);
  return files;
}

function getLiteralText(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

function isTypeOnlyImportDeclaration(node) {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    return clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((item) => item.isTypeOnly);
  }
  return false;
}

function isTypeOnlyExportDeclaration(node) {
  if (node.isTypeOnly) return true;
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    return node.exportClause.elements.length > 0 &&
      node.exportClause.elements.every((item) => item.isTypeOnly);
  }
  return false;
}

function isTypePosition(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current)) return true;
    if (
      ts.isStatement(current) ||
      ts.isExpression(current) ||
      ts.isSourceFile(current)
    ) return false;
  }
  return false;
}

function isDeclarationOrPropertyName(node) {
  const parent = node.parent;
  if (!parent) return false;

  if (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isPropertyDeclaration(parent) && parent.name === node) ||
    (ts.isMethodSignature(parent) && parent.name === node) ||
    (ts.isPropertySignature(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isFunctionExpression(parent) && parent.name === node) ||
    (ts.isClassDeclaration(parent) && parent.name === node) ||
    (ts.isClassExpression(parent) && parent.name === node) ||
    (ts.isTypeAliasDeclaration(parent) && parent.name === node) ||
    (ts.isInterfaceDeclaration(parent) && parent.name === node) ||
    (ts.isTypeParameterDeclaration(parent) && parent.name === node) ||
    (ts.isEnumDeclaration(parent) && parent.name === node) ||
    (ts.isEnumMember(parent) && parent.name === node) ||
    (ts.isImportClause(parent)) ||
    (ts.isImportSpecifier(parent)) ||
    (ts.isNamespaceImport(parent)) ||
    (ts.isExportSpecifier(parent)) ||
    (ts.isLabeledStatement(parent) && parent.label === node) ||
    ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node)
  ) return true;

  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return true;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return false;
  return false;
}

function hasProjectDeclaration(symbol, projectSourceFiles) {
  return !!symbol?.declarations?.some((declaration) =>
    projectSourceFiles.has(normalize(declaration.getSourceFile().fileName))
  );
}

function formatLocation(sourceFile, node) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: line + 1, column: character + 1 };
}

function checkModuleSpecifier(moduleName, node, sourceFile, root, diagnostics, typeOnly, options) {
  const sharedDir = options.sharedDir;
  if (TYPE_ALIASES.has(moduleName)) {
    if (!typeOnly) {
      const loc = formatLocation(sourceFile, node);
      diagnostics.push({
        file: sourceFile.fileName,
        ...loc,
        message: `"${moduleName}" is a declaration-only alias and may only be imported with "import type".`,
      });
    }
    return;
  }

  if (!moduleName.startsWith("./") && !moduleName.startsWith("../")) {
    const loc = formatLocation(sourceFile, node);
    diagnostics.push({
      file: sourceFile.fileName,
      ...loc,
      message: `external module "${moduleName}" is not supported. Only relative local modules and type-only KyouNime aliases are allowed.`,
    });
    return;
  }

  const resolved = ts.resolveModuleName(moduleName, sourceFile.fileName, options, ts.sys).resolvedModule;
  const candidate = resolved?.resolvedFileName
    ? normalize(resolved.resolvedFileName)
    : normalize(path.resolve(path.dirname(sourceFile.fileName), moduleName));

  if (!isInside(root, candidate) && !isInside(sharedDir, candidate)) {
    const loc = formatLocation(sourceFile, node);
    diagnostics.push({
      file: sourceFile.fileName,
      ...loc,
      message: `local import "${moduleName}" resolves outside this extension directory and shared/.`,
    });
    return;
  }

  if (candidate.split(path.sep).includes("node_modules")) {
    const loc = formatLocation(sourceFile, node);
    diagnostics.push({
      file: sourceFile.fileName,
      ...loc,
      message: "imports from node_modules are not supported; bundle only source files owned by this extension.",
    });
  }
}

function analyzeSourceFile(sourceFile, root, checker, projectSourceFiles, diagnostics, options) {
  function report(node, message) {
    diagnostics.push({
      file: sourceFile.fileName,
      ...formatLocation(sourceFile, node),
      message,
    });
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const moduleName = getLiteralText(node.moduleSpecifier);
      if (moduleName !== null) {
        checkModuleSpecifier(
          moduleName,
          node.moduleSpecifier,
          sourceFile,
          root,
          diagnostics,
          isTypeOnlyImportDeclaration(node),
          options,
        );
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const moduleName = getLiteralText(node.moduleSpecifier);
      if (moduleName !== null) {
        checkModuleSpecifier(
          moduleName,
          node.moduleSpecifier,
          sourceFile,
          root,
          diagnostics,
          isTypeOnlyExportDeclaration(node),
          options,
        );
      }
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      const moduleName = ts.isLiteralTypeNode(argument) ? getLiteralText(argument.literal) : null;
      if (moduleName !== null) {
        checkModuleSpecifier(moduleName, argument, sourceFile, root, diagnostics, true, options);
      }
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      report(node, "dynamic import() is unsupported; extension modules are bundled into one static ESM entry.");
    } else if (ts.isImportEqualsDeclaration(node)) {
      report(node, "TypeScript import-equals / CommonJS imports are unsupported; use ESM imports.");
    }

    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "globalThis") {
      const property = node.name.text;
      if (FORBIDDEN_GLOBALS.has(property) || TYPE_ONLY_HOST_GLOBALS.has(property)) {
        report(node, `accessing globalThis.${property} is not allowed; use only the documented extension host API.`);
      }
    } else if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "globalThis") {
      const property = getLiteralText(node.argumentExpression);
      if (property && (FORBIDDEN_GLOBALS.has(property) || TYPE_ONLY_HOST_GLOBALS.has(property))) {
        report(node, `accessing globalThis["${property}"] is not allowed; use only the documented extension host API.`);
      }
    }

    if (ts.isIdentifier(node) && !isDeclarationOrPropertyName(node)) {
      const forbidden = FORBIDDEN_GLOBALS.get(node.text);
      if (forbidden) {
        const symbol = checker.getSymbolAtLocation(node);
        if (!hasProjectDeclaration(symbol, projectSourceFiles)) {
          report(node, forbidden);
        }
      }

      if (TYPE_ONLY_HOST_GLOBALS.has(node.text) && !isTypePosition(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (!hasProjectDeclaration(symbol, projectSourceFiles)) {
          report(node, `"${node.text}" is a type-only host declaration and has no runtime global value.`);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

/**
 * Check source files under extension/template roots.
 * @param {string[]} roots Directories that each represent one extension.
 * @param {{ projectRoot?: string }} [options]
 * @returns {{ file: string, line: number, column: number, message: string }[]}
 */
export function checkCompatibility(roots, { projectRoot = ROOT } = {}) {
  const diagnostics = [];
  const normalizedRoots = roots.map(normalize);
  const files = [];

  for (const root of normalizedRoots) {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      diagnostics.push({ file: root, line: 1, column: 1, message: "extension source directory does not exist." });
      continue;
    }
    files.push(...collectSourceFiles(root, diagnostics));
  }

  const uniqueFiles = [...new Set(files)].sort();
  // Code shared by extensions is bundled into each of them, so it is checked
  // too. It may only import other shared modules.
  const sharedDir = normalize(path.join(projectRoot, "shared"));
  if (fs.existsSync(sharedDir)) {
    files.push(...collectSourceFiles(sharedDir, diagnostics));
    normalizedRoots.push(sharedDir);
  }
  const options = { ...readCompilerOptions(projectRoot), sharedDir };
  const typeDir = path.join(projectRoot, "types");
  const declarationFiles = fs.existsSync(typeDir)
    ? fs.readdirSync(typeDir)
        .filter((name) => name.endsWith(".d.ts"))
        .map((name) => normalize(path.join(typeDir, name)))
    : [];

  const program = ts.createProgram({
    rootNames: [...new Set([...declarationFiles, ...uniqueFiles])],
    options: { ...options, allowJs: true, noEmit: true },
  });
  const checker = program.getTypeChecker();
  const projectSourceFiles = new Set(uniqueFiles);
  const rootForFile = (file) =>
    normalizedRoots
      .filter((root) => isInside(root, file))
      .sort((a, b) => b.length - a.length)[0];

  for (const file of uniqueFiles) {
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) continue;
    const root = rootForFile(file);
    if (root) analyzeSourceFile(sourceFile, root, checker, projectSourceFiles, diagnostics, options);
  }

  return diagnostics.sort((a, b) =>
    a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column
  );
}

function main() {
  const args = process.argv.slice(2);
  const roots = args.length ? args.map((item) => path.resolve(item)) : collectRoots(ROOT);

  if (roots.length === 0) {
    console.error("error: no extension or template source directories found.");
    process.exitCode = 2;
    return;
  }

  const diagnostics = checkCompatibility(roots);
  if (diagnostics.length > 0) {
    console.error("QuickJS compatibility check failed:\n");
    for (const item of diagnostics) {
      const relative = path.relative(ROOT, item.file) || item.file;
      console.error(`  ${relative}:${item.line}:${item.column}`);
      console.error(`    error: ${item.message}\n`);
    }
    console.error(`${diagnostics.length} compatibility issue(s) found.`);
    process.exitCode = 1;
    return;
  }

  console.log("QuickJS compatibility checks passed.");
  console.log("  [OK] no unsupported Node.js or browser globals");
  console.log("  [OK] no external package imports");
  console.log("  [OK] local imports stay inside each extension or shared/");
  console.log("  [OK] no extension node_modules or runtime dependencies");
}

if (process.argv[1] && normalize(process.argv[1]) === normalize(fileURLToPath(import.meta.url))) {
  main();
}
