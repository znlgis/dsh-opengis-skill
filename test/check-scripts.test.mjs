import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;

/** Root-relative copy of everything the two check scripts read. */
const ENTRIES = ["package.json", "client.js", "assets", "adaptations", "lib", "README.md", "upstream.json", "docs", "locale", "cordis.patch.yml", "icon.svg", "scripts"];

function copyRepository(destination) {
  for (const entry of ENTRIES) cpSync(join(root, entry), join(destination, entry), { recursive: true });
}

function runScript(script, args, cwd) {
  return spawnSync(node, [script, ...args], { cwd, encoding: "utf8" });
}

test("check-adaptations passes on the real repository and names every skill", () => {
  const result = runScript(join(root, "scripts", "check-adaptations.mjs"), [], root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /check-adaptations: 45 file\(s\) checked, 0 problem\(s\)/u);
  assert.match(result.stdout, /^gdal: \d+ chars, ok$/mu);
});

test("check-adaptations checks only the named skills when arguments are given", () => {
  const result = runScript(join(root, "scripts", "check-adaptations.mjs"), ["gdal", "jts"], root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /check-adaptations: 2 file\(s\) checked, 0 problem\(s\)/u);
  assert.doesNotMatch(result.stdout, /^qgis-process:/mu);
});

test("check-adaptations fails on a missing adaptation and on an orphan adaptation", () => {
  const scratch = mkdtempSync(join(tmpdir(), "check-adaptations-"));
  try {
    copyRepository(scratch);
    rmSync(join(scratch, "adaptations", "gdal.md"));
    writeFileSync(join(scratch, "adaptations", "ghost.md"), "## DeepSeek Harness 使用建议\n");
    const result = runScript(join(scratch, "scripts", "check-adaptations.mjs"), [], scratch);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /adaptations\/gdal\.md: missing/u);
    assert.match(result.stderr, /adaptations\/ghost\.md: no matching skill/u);
    assert.match(result.stdout, /problem\(s\)/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-citations passes on the real repository", () => {
  const result = runScript(join(root, "scripts", "check-citations.mjs"), [], root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /check-citations:/u);
});

test("check-citations fails when an adaptation loads a skill that does not exist", () => {
  const scratch = mkdtempSync(join(tmpdir(), "check-citations-"));
  try {
    copyRepository(scratch);
    const file = join(scratch, "adaptations", "gdal.md");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text + "\n加载 `does-not-exist`\n");
    const result = runScript(join(scratch, "scripts", "check-citations.mjs"), [], scratch);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /does-not-exist/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-adaptations reports a requested skill whose adaptation is missing", () => {
  const result = runScript(join(root, "scripts", "check-adaptations.mjs"), ["ghost"], root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /adaptations\/ghost\.md: missing/u);
  assert.match(result.stdout, /check-adaptations: 0 file\(s\) checked, 1 problem\(s\)/u);
});

test("check-adaptations rejects guidance that does not start with the skill heading", () => {
  const scratch = mkdtempSync(join(tmpdir(), "check-adaptations-heading-"));
  try {
    copyRepository(scratch);
    writeFileSync(join(scratch, "adaptations", "gdal.md"), "# Wrong heading\n\n正文内容足够长，用来避免结构问题。\n");
    const result = runScript(join(scratch, "scripts", "check-adaptations.mjs"), ["gdal"], scratch);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /adaptations\/gdal\.md: must start with/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-citations reports a skill whose adaptation file is missing", () => {
  const scratch = mkdtempSync(join(tmpdir(), "check-citations-missing-"));
  try {
    copyRepository(scratch);
    rmSync(join(scratch, "adaptations", "gdal.md"));
    const result = runScript(join(scratch, "scripts", "check-citations.mjs"), [], scratch);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /adaptations\/gdal\.md: missing/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("check-citations --strict turns warnings into a failing exit code", () => {
  const normal = runScript(join(root, "scripts", "check-citations.mjs"), [], root);
  const strict = runScript(join(root, "scripts", "check-citations.mjs"), ["--strict"], root);
  assert.equal(normal.status, 0, normal.stdout + normal.stderr);
  assert.match(normal.stdout, /0 error\(s\), 7 warning\(s\)/u);
  assert.equal(strict.status, 1, strict.stdout + strict.stderr);
  assert.equal(strict.stdout, normal.stdout);
});
