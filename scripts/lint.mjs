#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const FORMAT_ONLY = process.argv.includes("--format-only");
const TARGET_DIRS = ["src", "tests", "scripts", "examples"];

const NODE_ONLY_SRC_FILES = new Set([
  path.normalize("src/cli.ts"),
  path.normalize("src/core/store.ts"),
  path.normalize("src/server/index.ts"),
  path.normalize("src/vite/index.ts")
]);

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (entry.isFile() && /\.(m?[jt]s)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const files = [];
for (const dir of TARGET_DIRS) {
  walkSourceFiles(path.join(ROOT, dir), files);
}

const errors = [];

for (const filePath of files) {
  const rel = path.normalize(path.relative(ROOT, filePath));
  const content = fs.readFileSync(filePath, "utf-8");

  // Formatting checks
  if (content.includes("\r\n")) {
    errors.push(`${rel}: contains CRLF line endings (use LF).`);
  }
  if (content.length > 0 && !content.endsWith("\n")) {
    errors.push(`${rel}: missing trailing newline at end of file.`);
  }
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/[ \t]+$/.test(line)) {
      errors.push(`${rel}:${i + 1}: trailing whitespace.`);
    }
    if (/^\t/.test(line)) {
      errors.push(`${rel}:${i + 1}: tab indentation found (use 2 spaces).`);
    }
  }

  if (FORMAT_ONLY) continue;

  const isTypeScript = /\.m?ts$/.test(rel);

  // Next.js JSX pages use JSX syntax inside .js files; skip plain node --check for those
  const isNextJsxExample =
    rel.startsWith(path.normalize("examples/nextjs-app-router/src/app/")) &&
    /<[A-Za-z][^>]*>/.test(content);

  // Syntax check JS/MJS files via node --check (TypeScript files are validated by tsc)
  if (!isTypeScript && !isNextJsxExample) {
    try {
      execFileSync(process.execPath, ["--check", filePath], { stdio: "pipe" });
    } catch (err) {
      const stderr = err.stderr ? String(err.stderr).trim() : String(err);
      errors.push(`${rel}: syntax error:\n${stderr}`);
    }
  }

  // Static quality rules for src/ and tests/
  if (rel.startsWith(`src${path.sep}`) || rel.startsWith(`tests${path.sep}`)) {
    if (/\bdebugger\b/.test(content)) {
      errors.push(`${rel}: contains debugger statement.`);
    }
    if (/@ts-ignore\b|@ts-nocheck\b/.test(content)) {
      errors.push(`${rel}: contains forbidden @ts-ignore or @ts-nocheck directive.`);
    }
    if (/c8\s+ignore|istanbul\s+ignore|v8\s+ignore/.test(content)) {
      errors.push(`${rel}: contains forbidden coverage ignore directive.`);
    }
  }

  if (rel.startsWith(`src${path.sep}`)) {
    // Browser-safe src modules must never import node:* built-ins
    if (
      !NODE_ONLY_SRC_FILES.has(rel) &&
      rel !== path.normalize("src/index.ts") &&
      rel !== path.normalize("src/core/index.ts")
    ) {
      if (/from\s+["']node:/.test(content)) {
        errors.push(`${rel}: browser-safe module must not import Node.js built-in modules.`);
      }
    }

    // Prevent stray console.log in library modules (allowed only in CLI and logger)
    if (
      rel !== path.normalize("src/cli.ts") &&
      rel !== path.normalize("src/core/logger.ts") &&
      /\bconsole\.log\s*\(/.test(content)
    ) {
      errors.push(`${rel}: avoid direct console.log() in library code (use logger instead).`);
    }
  }
}

if (errors.length > 0) {
  console.error(
    `[Mock & Replay Harness] ${FORMAT_ONLY ? "Format check" : "Lint"} failed with ${errors.length} issue(s):\n`
  );
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `[Mock & Replay Harness] ${FORMAT_ONLY ? "Format check" : "Lint"} passed (${files.length} files checked).`
);
