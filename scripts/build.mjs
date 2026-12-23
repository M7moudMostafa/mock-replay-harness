#!/usr/bin/env node
/**
 * Dual ESM + CommonJS TypeScript build pipeline for Mock & Replay Harness.
 *
 * 1. Compiles TypeScript -> `dist/esm/` (.js, .js.map, .d.ts, .d.ts.map) via `tsc`.
 * 2. Compiles TypeScript -> `dist/cjs/` (.js, .js.map) via `esbuild` and mirrors
 *    declaration files (.d.ts, .d.ts.map) with `dist/cjs/package.json` (`type: commonjs`)
 *    so both ESM and CJS consumers get accurate runtime code and TypeScript types.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { transform } from "esbuild";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const DIST_DIR = path.join(ROOT, "dist");
const ESM_DIR = path.join(DIST_DIR, "esm");
const CJS_DIR = path.join(DIST_DIR, "cjs");

function walkFiles(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, out);
    } else if (entry.isFile() && predicate(entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

async function buildCjsFile(srcFile) {
  const relPath = path.relative(SRC_DIR, srcFile);
  const outRelPath = relPath.replace(/\.ts$/, ".js");
  const outFile = path.join(CJS_DIR, outRelPath);
  const outDir = path.dirname(outFile);
  fs.mkdirSync(outDir, { recursive: true });

  let source = fs.readFileSync(srcFile, "utf-8");
  const hasShebang = source.startsWith("#!");
  let shebang = "";
  if (hasShebang) {
    const firstNewline = source.indexOf("\n");
    shebang = source.slice(0, firstNewline + 1);
    source = source.slice(firstNewline + 1);
  }

  const usesImportMetaUrl = source.includes("import.meta.url");
  const result = await transform(source, {
    loader: "ts",
    format: "cjs",
    target: "node18",
    sourcemap: "external",
    sourcefile: path.relative(outDir, srcFile).replace(/\\/g, "/"),
    ...(usesImportMetaUrl
      ? {
          define: { "import.meta.url": "__mrhImportMetaUrl" },
          banner: 'const __mrhImportMetaUrl = require("node:url").pathToFileURL(__filename).href;'
        }
      : {})
  });

  const mapFileName = `${path.basename(outFile)}.map`;
  const codeWithMap = `${shebang}${result.code}//# sourceMappingURL=${mapFileName}\n`;
  fs.writeFileSync(outFile, codeWithMap, "utf-8");
  fs.writeFileSync(`${outFile}.map`, result.map, "utf-8");
}

function mirrorDeclarations() {
  const declFiles = walkFiles(
    ESM_DIR,
    (name) => name.endsWith(".d.ts") || name.endsWith(".d.ts.map")
  );
  for (const file of declFiles) {
    const rel = path.relative(ESM_DIR, file);
    const dest = path.join(CJS_DIR, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
  }
}

async function main() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });

  // 1. Emit ESM JavaScript + source maps + .d.ts declarations via TypeScript compiler
  const tscBin = path.join(
    ROOT,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "tsc.cmd" : "tsc"
  );
  execFileSync(tscBin, ["-p", "tsconfig.build.json"], { stdio: "inherit" });

  fs.writeFileSync(path.join(ESM_DIR, "package.json"), '{\n  "type": "module"\n}\n', "utf-8");

  // 2. Emit CommonJS JavaScript + source maps via esbuild
  const tsFiles = walkFiles(SRC_DIR, (name) => name.endsWith(".ts") && !name.endsWith(".d.ts"));
  await Promise.all(tsFiles.map(buildCjsFile));

  // 3. Mirror declarations into dist/cjs with commonjs package marker for Node16/NodeNext resolution
  mirrorDeclarations();
  fs.writeFileSync(path.join(CJS_DIR, "package.json"), '{\n  "type": "commonjs"\n}\n', "utf-8");

  // 4. Mark CLI binaries executable
  for (const cliBin of [path.join(ESM_DIR, "cli.js"), path.join(CJS_DIR, "cli.js")]) {
    if (fs.existsSync(cliBin)) {
      fs.chmodSync(cliBin, 0o755);
    }
  }

  // 5. Copy Manifest V3 Chrome Extension bundle into dist/chrome-extension
  const chromeSrcDir = path.join(ROOT, "extensions", "chrome");
  const chromeDistDir = path.join(DIST_DIR, "chrome-extension");
  if (fs.existsSync(chromeSrcDir)) {
    fs.cpSync(chromeSrcDir, chromeDistDir, { recursive: true });
  }

  console.log(
    `[Mock & Replay Harness] Built ${tsFiles.length} modules for ESM (dist/esm) and CommonJS (dist/cjs) with declarations, source maps, and Chrome Extension.`
  );
}

main().catch((err) => {
  console.error("[Mock & Replay Harness] Build failed:", err);
  process.exit(1);
});
