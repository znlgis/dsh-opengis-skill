import assert from "node:assert/strict";
import test from "node:test";

import {
  cli,
  defaultRun,
  evaluate,
  expectedFiles,
  main,
  parseArguments,
  parseCoverage,
  POLICY,
  REPORT_START,
  REPORT_END,
  UsageError
} from "../scripts/check-coverage.mjs";

const MARK = "\u2139";

/**
 * Build a coverage table shaped exactly like Node's reporter output.
 *
 * @param entries - { lib: [file, line, branch, funcs][], scripts: [...], aggregate: [line, branch, funcs] }.
 * @returns the text a test run would print.
 */
function table(entries) {
  const lines = [MARK + " " + REPORT_START, MARK + " " + "-".repeat(20), MARK + " file | line % | branch % | funcs % | uncovered lines"];
  for (const section of ["lib", "scripts"]) {
    const rows = entries[section] ?? [];
    if (rows.length === 0) continue;
    lines.push(MARK + " " + section + " |        |          |         | ");
    for (const [file, line, branch, funcs] of rows) {
      lines.push(MARK + "  " + file + " | " + line + " | " + branch + " | " + funcs + " | 1-2");
    }
  }
  if (entries.aggregate !== undefined) {
    const [line, branch, funcs] = entries.aggregate;
    lines.push(MARK + " all files | " + line + " | " + branch + " | " + funcs + " | ");
  }
  lines.push(MARK + " " + REPORT_END);
  return lines.join("\n");
}

const fullyCovered = (file, extension = "js") => [file + "." + extension, "100.00", "100.00", "100.00"];

test("parseCoverage reads per-file rows and the weighted all-files aggregate", () => {
  const parsed = parseCoverage(table({
    lib: [["catalog.js", "99.59", "86.44", "100.00"], ["markdown-links.js", "100.00", "92.59", "100.00"]],
    scripts: [["validate-checks.mjs", "100.00", "90.00", "100.00"]],
    aggregate: ["97.50", "89.10", "98.00"]
  }));
  assert.equal(parsed.rows.size, 3);
  assert.deepEqual(parsed.rows.get("lib/catalog.js"), { section: "lib", file: "catalog.js", line: 99.59, branch: 86.44, funcs: 100 });
  assert.deepEqual(parsed.rows.get("scripts/validate-checks.mjs").file, "validate-checks.mjs");
  assert.deepEqual(parsed.aggregate, { line: 97.5, branch: 89.1, funcs: 98 });
});

test("parseCoverage ignores text outside the report and rows without a section", () => {
  const parsed = parseCoverage([
    "informational output before the report",
    MARK + " nested.js | 100 | 100 | 100 | ",
    table({ lib: [fullyCovered("catalog")], aggregate: ["100", "100", "100"] }),
    "trailing output after the report",
    MARK + " ignored.js | 1 | 1 | 1 | "
  ].join("\n"));
  assert.deepEqual([...parsed.rows.keys()], ["lib/catalog.js"]);
});

test("parseCoverage keeps only lib and scripts sections", () => {
  const parsed = parseCoverage(table({
    lib: [fullyCovered("catalog")],
    scripts: [fullyCovered("check-coverage", "mjs")],
    aggregate: ["100", "100", "100"]
  }));
  assert.deepEqual([...parsed.rows.keys()], ["lib/catalog.js", "scripts/check-coverage.mjs"]);
  assert.equal(parsed.aggregate.branch, 100);
});

test("parseCoverage returns empty rows and no aggregate for empty tables", () => {
  const parsed = parseCoverage(table({}));
  assert.equal(parsed.rows.size, 0);
  assert.equal(parsed.aggregate, undefined);
});

test("evaluate passes when every floor holds", () => {
  const verdict = evaluate({
    rows: new Map([["lib/catalog.js", { section: "lib", file: "catalog.js", line: 100, branch: 90, funcs: 100 }]]),
    aggregate: { line: 95, branch: 88, funcs: 95 }
  });
  assert.deepEqual(verdict.failures, []);
  assert.equal(verdict.tables.length, 1);
});

test("evaluate reports every per-file floor that is missed", () => {
  const verdict = evaluate({
    rows: new Map([
      ["lib/diagnose.js", { section: "lib", file: "diagnose.js", line: 80, branch: 70, funcs: 60 }],
      ["scripts/diagnose.mjs", { section: "scripts", file: "diagnose.mjs", line: 80, branch: 70, funcs: 60 }]
    ]),
    aggregate: { line: 100, branch: 100, funcs: 100 }
  });
  assert.equal(verdict.failures.length, 6);
  assert.ok(verdict.failures.some((line) => line.startsWith("lib/diagnose.js: branch 70% < 90%")));
  assert.ok(verdict.failures.some((line) => line.startsWith("scripts/diagnose.mjs: funcs 60% < 85%")));
});

test("evaluate sits exactly on the floors without failing", () => {
  const verdict = evaluate({
    rows: new Map([
      ["lib/catalog.js", { section: "lib", file: "catalog.js", line: 90, branch: 90, funcs: 90 }],
      ["scripts/check-coverage.mjs", { section: "scripts", file: "check-coverage.mjs", line: 85, branch: 85, funcs: 85 }]
    ]),
    aggregate: { line: 95, branch: 88, funcs: 95 }
  });
  assert.deepEqual(verdict.failures, []);
});

test("evaluate flags a missing aggregate row as a failure", () => {
  const verdict = evaluate({ rows: new Map(), aggregate: { line: 0, branch: 0, funcs: 0 } });
  assert.equal(verdict.failures.length, 3);
  assert.ok(verdict.failures.every((line) => line.startsWith("aggregate ")));
});

test("the policy is the documented one and frozen", () => {
  assert.deepEqual(POLICY.lib, { branch: 90, line: 90, funcs: 90 });
  assert.deepEqual(POLICY.scripts, { branch: 85, line: 85, funcs: 85 });
  assert.deepEqual(POLICY.aggregate, { branch: 88, line: 95, funcs: 95 });
  assert.equal(Object.isFrozen(POLICY), true);
});

test("main passes the gate, writes the report, and logs the rows", () => {
  const logged = [];
  const written = [];
	const code = main({
		cwd: "fixture",
		jsonPath: "reports/coverage.json",
		expectedFiles: ["lib/catalog.js", "scripts/check-coverage.mjs"],
		log: (line) => logged.push(line),
    error: (line) => logged.push("ERR " + line),
    writeFile: (file, data) => written.push([file, data]),
    run: () => ({
      status: 0,
      stdout: table({
        lib: [fullyCovered("catalog")],
        scripts: [fullyCovered("check-coverage", "mjs")],
        aggregate: ["100.00", "100.00", "100.00"]
      })
    })
  });
  assert.equal(code, 0);
  assert.equal(written.length, 1);
  assert.ok(written[0][0].replaceAll("\\", "/").endsWith("reports/coverage.json"));
	assert.equal(JSON.parse(written[0][1]).totals.line, 100);
		assert.deepEqual(JSON.parse(written[0][1]).expectedFiles, ["lib/catalog.js", "scripts/check-coverage.mjs"]);
		assert.deepEqual(JSON.parse(written[0][1]).missingFiles, []);
  assert.ok(logged.some((line) => line.startsWith("aggregate")));
  assert.equal(logged.some((line) => line.startsWith("ERR ")), false);
});

test("main fails the gate on a floor breach and honours --no-enforce", () => {
  const output = table({
    lib: [["catalog.js", "90.00", "80.00", "100.00"]],
    aggregate: ["100.00", "100.00", "100.00"]
  });
	const strict = main({ cwd: "fixture", expectedFiles: ["lib/catalog.js"], writeFile: () => {}, log: () => {}, error: () => {}, run: () => ({ status: 0, stdout: output }) });
	assert.equal(strict, 1);
	const relaxed = main({ cwd: "fixture", expectedFiles: ["lib/catalog.js"], enforce: false, writeFile: () => {}, log: () => {}, error: () => {}, run: () => ({ status: 0, stdout: output }) });
  assert.equal(relaxed, 0);
});

test("main fails when the coverage run fails, and when nothing parses", () => {
	const failed = main({
		cwd: "fixture",
		expectedFiles: ["lib/catalog.js"],
		writeFile: () => {},
    log: () => {},
    error: () => {},
    run: () => ({ status: 3, stdout: table({ lib: [fullyCovered("catalog")], aggregate: ["100", "100", "100"] }) })
  });
  assert.equal(failed, 3);
	const empty = main({ cwd: "fixture", expectedFiles: ["lib/catalog.js"], writeFile: () => {}, log: () => {}, error: () => {}, run: () => ({ status: 0, stdout: "no table here" }) });
  assert.equal(empty, 1);
});

test("main writes into a nested report directory by default", () => {
  const written = [];
	main({
		cwd: "fixture",
		expectedFiles: ["lib/catalog.js"],
		writeFile: (file, data) => written.push([file, data]),
    log: () => {},
    error: () => {},
    run: () => ({ status: 0, stdout: table({ lib: [fullyCovered("catalog")], aggregate: ["100", "100", "100"] }) })
  });
  assert.equal(written.length, 1);
  assert.ok(written[0][0].replaceAll("\\", "/").endsWith("reports/coverage.json"));
});
test("defaultWrite creates the report directory and writes the file", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { defaultWrite } = await import("../scripts/check-coverage.mjs");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-gate-"));
  try {
    const file = join(scratch, "nested", "coverage.json");
    defaultWrite(file, "{\"ok\":true}\n");
    assert.equal(readFileSync(file, "utf8"), "{\"ok\":true}\n");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("defaultRun spawns node with the given arguments", async () => {
  const { defaultRun } = await import("../scripts/check-coverage.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-run-"));
  try {
    const result = defaultRun(scratch, ["-e", "process.stdout.write('spawned')"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "spawned");
  } finally {
    const { rmSync } = await import("node:fs");
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("cli parses --json and --no-enforce and delegates to main", () => {
  const written = [];
  const deps = {
    expectedFiles: ["lib/catalog.js"],
    writeFile: (file, data) => written.push([file, data]),
    log: () => {},
    error: () => {},
    run: () => ({ status: 0, stdout: table({ lib: [fullyCovered("catalog")], aggregate: ["100", "100", "100"] }) })
  };
  assert.equal(cli([], deps), 0);
  assert.ok(written[0][0].replaceAll("\\", "/").endsWith("reports/coverage.json"));
  assert.equal(cli(["--json", "custom/path.json"], deps), 0);
  assert.ok(written[1][0].replaceAll("\\", "/").endsWith("custom/path.json"));
  assert.equal(cli(["--no-enforce"], { ...deps, run: () => ({ status: 0, stdout: table({ lib: [["catalog.js", "90", "10", "100"]], aggregate: ["100", "100", "100"] }) }) }), 0);
});
test("parseCoverage skips rows before a section header and rows inside test section", () => {
  const text = [
    MARK + " " + REPORT_START,
    MARK + "  stray.js | 50 | 50 | 50 | ",
    MARK + " test |        |          |         | ",
    MARK + "  helper.js | 100 | 100 | 100 | ",
    MARK + " lib |        |          |         | ",
    MARK + "  catalog.js | 99 | 90 | 100 | ",
    MARK + " all files | 99 | 90 | 100 | "
  ].join("\n");
  const parsed = parseCoverage(text);
  assert.deepEqual([...parsed.rows.keys()], ["lib/catalog.js"]);
  assert.deepEqual(parsed.aggregate, { line: 99, branch: 90, funcs: 100 });
});

test("parseCoverage handles CRLF, blank lines and repeated section headers", () => {
  const text = [
    MARK + " " + REPORT_START,
    "",
    MARK + " lib |        |          |         | ",
    MARK + "  catalog.js | 99 | 90 | 100 | ",
    "",
    MARK + " lib |        |          |         | ",
    MARK + "  taxonomy.js | 100 | 95 | 100 | ",
    MARK + " all files | 99 | 92 | 100 | ",
    MARK + " " + REPORT_END
  ].join("\r\n");
  const parsed = parseCoverage(text);
  assert.equal(parsed.rows.size, 2);
  assert.equal(parsed.aggregate.branch, 92);
});

test("evaluate tolerates a policy without a section entry", () => {
  const verdict = evaluate(
    { rows: new Map([["lib/catalog.js", { section: "lib", file: "catalog.js", line: 50, branch: 50, funcs: 50 }]]), aggregate: { line: 100, branch: 100, funcs: 100 } },
    { scripts: { branch: 0, line: 0, funcs: 0 }, aggregate: { branch: 0, line: 0, funcs: 0 } }
  );
  assert.deepEqual(verdict.failures, []);
  assert.equal(verdict.tables.length, 0);
});

test("main uses the default writer and fails the gate on a breach", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-main-"));
  try {
	const code = main({
		cwd: scratch,
		jsonPath: "reports/coverage.json",
		expectedFiles: ["lib/catalog.js"],
		run: () => ({ status: 0, stdout: table({ lib: [["catalog.js", "90", "10", "100"]], aggregate: ["100", "100", "100"] }) })
    });
    assert.equal(code, 1);
    const report = JSON.parse(readFileSync(join(scratch, "reports", "coverage.json"), "utf8"));
    assert.equal(report.failures.length, 1);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("cli forwards --tests to the coverage run", async () => {
  const { cli } = await import("../scripts/check-coverage.mjs");
  const calls = [];
	const code = cli(["--tests", "test/a.test.mjs", "test/b.test.mjs", "--json", "out.json", "--no-enforce"], {
		run: (cwd, files) => {
			calls.push({ cwd, files });
			return { status: 0, stdout: table({ lib: [fullyCovered("catalog")], aggregate: ["100", "100", "100"] }) };
		},
		expectedFiles: ["lib/catalog.js"],
		writeFile: (file) => { calls.push({ file }); },
		log: () => {},
		error: () => {}
	});
	assert.equal(code, 0);
	assert.deepEqual(calls[0].files, ["test/a.test.mjs", "test/b.test.mjs"], "--tests must stop at the next flag and never swallow --json's value");
	assert.ok(calls[1].file.replaceAll("\\", "/").endsWith("out.json"), "--json parses its own path value");
});

test("parseArguments is strict about values, empty --tests lists and unknown flags", () => {
  assert.deepEqual(parseArguments([]), { jsonPath: undefined, testFiles: [], enforce: true, help: false });
  assert.deepEqual(parseArguments(["--json", "out.json", "--tests", "test/a.test.mjs", "test/b.test.mjs", "--no-enforce"]), {
    jsonPath: "out.json",
    testFiles: ["test/a.test.mjs", "test/b.test.mjs"],
    enforce: false,
    help: false
  });
  assert.equal(parseArguments(["--help"]).help, true);
  assert.equal(parseArguments(["-h"]).help, true);
  for (const invocation of [
    ["--json"],
    ["--json", "--no-enforce"],
    ["--tests"],
    ["--tests", "--json", "out.json"],
    ["--bogus"],
    ["positional"],
    ["--json=out.json"]
  ]) {
    assert.throws(() => parseArguments(invocation), UsageError, JSON.stringify(invocation));
  }
});

test("cli reports usage errors with exit code 2, never writes a report and supports --help", () => {
  const written = [];
  const errors = [];
  const logged = [];
  const deps = {
    writeFile: (file, data) => written.push([file, data]),
    run: () => {
      throw new Error("the runner must not start for a bad invocation");
    },
    log: (line) => logged.push(line),
    error: (line) => errors.push(line)
  };
  for (const invocation of [["--json"], ["--json", "--no-enforce"], ["--tests"], ["--tests", "--no-enforce"], ["--bogus"]]) {
    assert.equal(cli(invocation, deps), 2, JSON.stringify(invocation));
    assert.ok(errors.some((line) => line.startsWith("coverage gate: ")), JSON.stringify(errors));
    assert.ok(errors.some((line) => line.startsWith("Usage: node scripts/check-coverage.mjs")));
  }
  assert.deepEqual(written, [], "a bad invocation must not write any report");
  const helpLogged = [];
  assert.equal(cli(["--help"], { ...deps, log: (line) => helpLogged.push(line) }), 0);
  assert.ok(helpLogged[0].startsWith("Usage: node scripts/check-coverage.mjs"));
  assert.equal(cli(["-h"], deps), 0);
});

test("cli writes no default report when --json is malformed through the real entry point", async () => {
  const { spawnSync } = await import("node:child_process");
  const { existsSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { dirname, join, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-args-"));
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    for (const args of [["--json"], ["--tests"], ["--bogus"], ["--json", "--no-enforce"]]) {
      const result = spawnSync(process.execPath, [resolve(here, "../scripts/check-coverage.mjs"), ...args], {
        cwd: scratch,
        encoding: "utf8"
      });
      assert.equal(result.status, 2, JSON.stringify(args) + " -> " + result.stdout + result.stderr);
      assert.match(String(result.stderr), /coverage gate: /u);
      assert.equal(existsSync(join(scratch, "reports", "coverage.json")), false, "malformed args must not fall back to the default report path");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("expectedFiles scans lib/*.js and scripts/*.mjs and skips declarations and other files", async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-expected-"));
  try {
    mkdirSync(join(scratch, "lib"), { recursive: true });
    mkdirSync(join(scratch, "scripts"), { recursive: true });
    writeFileSync(join(scratch, "lib", "b.js"), "export const b = 1;\n");
    writeFileSync(join(scratch, "lib", "a.js"), "export const a = 1;\n");
    writeFileSync(join(scratch, "lib", "a.d.ts"), "export declare const a: number;\n");
    writeFileSync(join(scratch, "lib", "notes.txt"), "not code\n");
    writeFileSync(join(scratch, "scripts", "tool.mjs"), "export const t = 1;\n");
    writeFileSync(join(scratch, "scripts", "tool.json"), "{}\n");
    assert.deepEqual(expectedFiles(scratch), ["lib/a.js", "lib/b.js", "scripts/tool.mjs"]);
    assert.deepEqual(expectedFiles(join(scratch, "missing")), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("evaluate diffs the expected file set in both directions", () => {
  const rows = new Map([
    ["lib/present.js", { section: "lib", file: "present.js", line: 100, branch: 100, funcs: 100 }],
    ["lib/stale.js", { section: "lib", file: "stale.js", line: 100, branch: 100, funcs: 100 }]
  ]);
  const verdict = evaluate({ rows, aggregate: { line: 100, branch: 100, funcs: 100 } }, POLICY, ["lib/present.js", "lib/new.js"]);
  assert.deepEqual(verdict.missingFiles, ["lib/new.js"]);
  assert.deepEqual(verdict.unexpectedFiles, ["lib/stale.js"]);
  assert.ok(verdict.failures.some((line) => line.includes("lib/new.js: expected file has no coverage row")));
  assert.ok(verdict.failures.some((line) => line.includes("lib/stale.js: coverage row for a file outside the expected set")));
  assert.deepEqual(verdict.tables.map((row) => row.key), ["lib/present.js"], "a row outside the expected set is not reported as passing");
  const clean = evaluate({ rows: new Map([["lib/present.js", { section: "lib", file: "present.js", line: 100, branch: 100, funcs: 100 }]]), aggregate: { line: 100, branch: 100, funcs: 100 } }, POLICY, ["lib/present.js"]);
  assert.deepEqual(clean.failures, []);
  assert.deepEqual(clean.missingFiles, []);
  assert.deepEqual(clean.unexpectedFiles, []);
});

test("main fails when an expected file has no coverage row and when the expected set is empty", async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-expected-main-"));
  try {
    mkdirSync(join(scratch, "lib"), { recursive: true });
    writeFileSync(join(scratch, "lib", "tested.js"), "export const tested = 1;\n");
    writeFileSync(join(scratch, "lib", "never-imported.js"), "export const hidden = 1;\n");
    const written = [];
    const failures = [];
    const code = main({
      cwd: scratch,
      jsonPath: "reports/coverage.json",
      run: () => ({ status: 0, stdout: table({ lib: [fullyCovered("tested")], aggregate: ["100", "100", "100"] }) }),
      writeFile: (file, data) => written.push([file, data]),
      log: () => {},
      error: (line) => failures.push(line)
    });
    assert.equal(code, 1, "an untested lib file must fail the gate even when every reported row is at 100%");
    assert.ok(failures.some((line) => line.includes("lib/never-imported.js: expected file has no coverage row")));
    const report = JSON.parse(written[0][1]);
    assert.deepEqual(report.expectedFiles, ["lib/never-imported.js", "lib/tested.js"]);
    assert.deepEqual(report.missingFiles, ["lib/never-imported.js"]);
    assert.deepEqual(report.unexpectedFiles, []);
    const emptyReport = [];
    const emptyCode = main({
      cwd: join(scratch, "nowhere"),
      jsonPath: "reports/empty.json",
      run: () => ({ status: 0, stdout: table({ lib: [fullyCovered("tested")], aggregate: ["100", "100", "100"] }) }),
      writeFile: (file, data) => emptyReport.push([file, data]),
      log: () => {},
      error: () => {}
    });
    assert.equal(emptyCode, 1);
    assert.ok(JSON.parse(emptyReport[0][1]).failures.some((line) => line.startsWith("no expected lib/*.js or scripts/*.mjs files found")));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("parseCoverage accepts Node 22 '#' prefixes and ANSI-colored tables", () => {
  const lines = [
    "# start of coverage report",
    "# ------------------------------------------------------------",
    "# file | line % | branch % | funcs % | uncovered lines",
    "# lib |       |          |         |",
    "#  node22.js | 98.00 | 91.00 | 96.00 | 1-2",
    "#  nested.js | 97.00 | 90.00 | 95.00 |",
    "# all files | 97.50 | 90.50 | 95.50 |",
    "# end of coverage report",
    ""
  ];
  const colored = lines.map((line) => "\u001b[36m" + line + "\u001b[39m").join("\r\n");
  const parsed = parseCoverage(colored);
  assert.deepEqual([...parsed.rows.keys()], ["lib/node22.js", "lib/nested.js"]);
  assert.deepEqual(parsed.rows.get("lib/node22.js"), { section: "lib", file: "node22.js", line: 98, branch: 91, funcs: 96 });
  assert.deepEqual(parsed.aggregate, { line: 97.5, branch: 90.5, funcs: 95.5 });
});

test("defaultRun strips NODE_TEST_CONTEXT so a nested test run still prints coverage", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-env-"));
  try {
    const result = defaultRun(scratch, ["-e", "process.stdout.write(String(process.env.NODE_TEST_CONTEXT))"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "undefined", "the child must not inherit the harness test context");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the script works as a CLI entry point with a narrowed test run", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { dirname, join, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const scratch = mkdtempSync(join(tmpdir(), "coverage-cli-"));
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    const result = spawnSync(process.execPath, [
      resolve(here, "../scripts/check-coverage.mjs"),
      "--no-enforce",
      "--tests", "test/markdown-links.test.mjs",
      "--json", join(scratch, "coverage.json")
    ], { cwd: resolve(here, ".."), encoding: "utf8" });
    assert.equal(result.status, 0, String(result.stderr));
    assert.match(String(result.stdout), /aggregate/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
