import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO_ROOT, "scripts", "validate-skills.mjs");
const NODE = process.execPath;

function run(args, cwd) {
	const result = spawnSync(NODE, [CLI].concat(args), { cwd: cwd || REPO_ROOT, encoding: "utf8", timeout: 120_000 });
	return { status: result.status, signal: result.signal, stdout: String(result.stdout || ""), stderr: String(result.stderr || "") };
}

test("validate-skills CLI prints the one-line summary and exits 0 on the repository", () => {
	const result = run([]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /^validate-skills: 45 skills, \d+ asset files, 45 DSH adaptations, \d+ asset bytes, catalog \d+ chars \(~\d+ tokens\), 0 error\(s\), 0 warning\(s\)\n$/);
	assert.equal(result.stderr, "");
});

test("validate-skills --json prints a machine-readable report", () => {
	const result = run(["--json"]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	const report = JSON.parse(result.stdout);
	assert.equal(report.ok, true);
	assert.equal(report.exitCode, 0);
	assert.equal(report.summary.skills, 45);
	assert.equal(report.summary.adaptations, 45);
	assert.equal(report.summary.errors, 0);
	assert.equal(report.summary.warnings, 0);
	assert.deepEqual(report.errors, []);
	assert.deepEqual(report.warnings, []);
	assert.equal(report.stdout, undefined);
	assert.doesNotMatch(result.stdout, /validate-skills:/);
});

test("validate-skills --help prints usage and exits 0", () => {
	const result = run(["--help"]);
	assert.equal(result.status, 0);
	assert.match(result.stdout, /Usage: node scripts\/validate-skills\.mjs \[--json\] \[--help\]/);
	const short = run(["-h"]);
	assert.equal(short.status, 0);
	assert.equal(short.stdout, result.stdout);
});

test("validate-skills rejects unknown arguments with exit code 2", () => {
	const result = run(["--bogus", "extra"]);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /unknown argument\(s\): --bogus extra/);
	assert.match(result.stderr, /Usage: node scripts\/validate-skills\.mjs/);
});

test("validate-skills reports errors and exits 1 outside a valid package", () => {
	const scratch = mkdtempSync(join(tmpdir(), "opengis-validate-cli-"));
	try {
		cpSync(join(REPO_ROOT, "scripts"), join(scratch, "scripts"), { recursive: true });
		cpSync(join(REPO_ROOT, "lib"), join(scratch, "lib"), { recursive: true });
		const cli = join(scratch, "scripts", "validate-skills.mjs");
		const result = spawnSync(NODE, [cli], { cwd: scratch, encoding: "utf8", timeout: 120_000 });
		assert.equal(result.status, 1, result.stdout + result.stderr);
		assert.match(String(result.stderr), /  error: package\.json: /);
		assert.match(String(result.stdout), /validate-skills: 0 skills, 0 asset files, 0 DSH adaptations, 0 asset bytes, catalog 0 chars \(~0 tokens\), \d+ error\(s\), \d+ warning\(s\)/);
		const json = spawnSync(NODE, [cli, "--json"], { cwd: scratch, encoding: "utf8", timeout: 120_000 });
		assert.equal(json.status, 1);
		const report = JSON.parse(String(json.stdout));
		assert.equal(report.ok, false);
		assert.equal(report.exitCode, 1);
		assert.ok(report.errors.length > 0);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
