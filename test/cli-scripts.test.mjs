import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildReport,
  cli as compatCli,
  MARKER,
  parseTap,
  parseArguments as parseCompatArguments,
  readOption,
  renderMarkdown,
  REPORT_VERSION,
  runSuite,
  SUITES,
  UsageError as CompatUsageError
} from "../scripts/compat-report.mjs";
import { cli as diagnoseCli, formatReport, parseArguments as parseDiagnoseArguments, renderHuman, UsageError as DiagnoseUsageError } from "../scripts/diagnose.mjs";
import { cli as adaptationsCli, parseArguments as parseAdaptationsArguments } from "../scripts/check-adaptations.mjs";
import { cli as citationsCli, parseArguments as parseCitationsArguments } from "../scripts/check-citations.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

const scratch = () => mkdtempSync(join(tmpdir(), "cli-scripts-"));

const healthyReport = () => ({
  provider: "opengis-skill",
  packageVersion: "1.2.3",
  skills: 45,
  visible: 40,
  catalogTokens: 4108,
  hostVersionHint: "0.2.2-rc.5",
  healthy: true,
  missing: [],
  degraded: [],
  danglingRefs: [],
  hashMismatch: [],
  problems: []
});

const renderableReport = () => ({
  generatedAt: "2026-01-01T00:00:00.000Z",
  scriptVersion: REPORT_VERSION,
  packageVersion: "1.2.3",
  hostVersionHint: null,
  node: "v24.9.0",
  platform: "win32 x64"
});

const suiteResult = (overrides = {}) => ({
  file: "test/x.test.mjs",
  label: "x",
  command: "node --test --test-reporter=tap test/x.test.mjs",
  status: "pass",
  exitCode: 0,
  counts: { tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0 },
  durationMs: 12,
  reason: "",
  ...overrides
});

test("readOption returns the value after a flag and undefined when absent", () => {
  assert.equal(readOption(["--out", "x.md"], "--out"), "x.md");
  assert.equal(readOption([], "--out"), undefined);
});

test("parseTap reads every counter and defaults the rest to zero", () => {
  const counts = parseTap(["# tests 9", "# pass 8", "# fail 1", "# cancelled 0", "# skipped 0", "# todo 0", "not a counter"].join("\n"));
  assert.deepEqual(counts, { tests: 9, pass: 8, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
  assert.deepEqual(parseTap(undefined), { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
});

test("runSuite records not-run when the suite file is missing", () => {
  const dir = scratch();
  try {
    const result = runSuite({ file: "missing.test.mjs", label: "m" }, { root: dir });
    assert.equal(result.status, "not-run");
    assert.match(result.reason, /测试文件不存在/u);
    assert.equal(result.exitCode, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSuite classifies spawn errors, signals, exit codes and empty runs", () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "present.test.mjs"), "export const x = 1;\n");
    const base = { file: "present.test.mjs", label: "p" };
    const spawnFor = (result) => () => result;
    const errored = runSuite(base, { root: dir, spawn: spawnFor({ error: { code: "ENOENT" }, stdout: "" }) });
    assert.equal(errored.status, "not-run");
    assert.match(errored.reason, /无法启动测试进程: ENOENT/u);
    const signal = runSuite(base, { root: dir, spawn: spawnFor({ signal: "SIGTERM", status: null, stdout: "" }) });
    assert.equal(signal.status, "fail");
    assert.match(signal.reason, /SIGTERM/u);
    const timeout = runSuite(base, { root: dir, spawn: spawnFor({ error: { code: "ETIMEDOUT", message: "spawnSync ETIMEDOUT" }, signal: "SIGTERM", status: null, stdout: "" }) });
    assert.equal(timeout.status, "fail", "a timeout is a failure, never not-run");
    assert.match(timeout.reason, /超时/u);
    assert.match(timeout.reason, /SIGTERM/u);
    const killed = runSuite(base, { root: dir, spawn: spawnFor({ error: { code: "EPERM" }, signal: "SIGKILL", status: null, stdout: "" }) });
    assert.equal(killed.status, "fail", "a signaled child is a failure even when spawnSync also reports an error");
    assert.match(killed.reason, /SIGKILL/u);
    const accessDenied = runSuite(base, { root: dir, spawn: spawnFor({ error: { code: "EACCES" }, signal: null, status: null, stdout: "" }) });
    assert.equal(accessDenied.status, "not-run", "a startup failure with no signal stays not-run");
    assert.match(accessDenied.reason, /EACCES/u);
    const failing = runSuite(base, { root: dir, spawn: spawnFor({ status: 1, signal: null, stdout: "# tests 2\n# pass 1\n# fail 1\n", stderr: "boom\n" }) });
    assert.equal(failing.status, "fail");
    assert.match(failing.reason, /1 个用例失败/u);
    assert.match(failing.reason, /boom/u);
    const badExit = runSuite(base, { root: dir, spawn: spawnFor({ status: 2, signal: null, stdout: "# tests 1\n# pass 1\n# fail 0\n", stderr: "" }) });
    assert.equal(badExit.status, "fail");
    assert.match(badExit.reason, /退出码 2/u);
    const skippedOnly = runSuite(base, { root: dir, spawn: spawnFor({ status: 0, signal: null, stdout: "# tests 1\n# pass 0\n# fail 0\n# skipped 1\n", stderr: "" }) });
    assert.equal(skippedOnly.status, "not-run");
    assert.match(skippedOnly.reason, /跳过/u);
    const empty = runSuite(base, { root: dir, spawn: spawnFor({ status: 0, signal: null, stdout: "", stderr: "" }) });
    assert.equal(empty.status, "not-run");
    assert.match(empty.reason, /没有执行任何用例/u);
    const passing = runSuite(base, { root: dir, spawn: spawnFor({ status: 0, signal: null, stdout: "# tests 2\n# pass 2\n# fail 0\n", stderr: "" }) });
    assert.equal(passing.status, "pass");
    assert.ok(passing.durationMs >= 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSuite reports a real passing suite and a failing one through the real spawn", () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "ok.test.mjs"), "import test from 'node:test';\nimport assert from 'node:assert';\ntest('ok', () => assert.equal(1, 1));\n");
    const passing = runSuite({ file: "ok.test.mjs", label: "ok" }, { root: dir });
    assert.equal(passing.status, "pass");
    assert.ok(passing.counts.pass >= 1);
    writeFileSync(join(dir, "bad.test.mjs"), "import test from 'node:test';\nimport assert from 'node:assert';\ntest('bad', () => assert.equal(1, 2));\n");
    const failing = runSuite({ file: "bad.test.mjs", label: "bad" }, { root: dir });
    assert.equal(failing.status, "fail");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderMarkdown includes the marker, rows, verdicts and notes", () => {
  const markdown = renderMarkdown({
    ...renderableReport(),
    suites: [suiteResult(), suiteResult({ file: "test/y.test.mjs", status: "not-run", exitCode: null, reason: "missing" })]
  });
  assert.ok(markdown.startsWith(MARKER));
  assert.match(markdown, /未探测到/u);
  assert.match(markdown, /\| .test\/x\.test\.mjs. .* \| pass \|/u);
  assert.match(markdown, /## 未全部通过的原因/u);
  assert.match(markdown, /missing/u);
  assert.match(markdown, /共 2 个证据套件：1 个 pass/u);
});

test("renderMarkdown omits the notes section when every suite passed", () => {
  const markdown = renderMarkdown({ ...renderableReport(), suites: [suiteResult()] });
  assert.doesNotMatch(markdown, /未全部通过的原因/u);
  assert.match(markdown, /1 个 pass，0 个未 pass/u);
});

test("buildReport assembles the report from injectable parts", () => {
  const report = buildReport({
    diagnose: () => ({ ...healthyReport(), packageVersion: "9.9.9", hostVersionHint: null }),
    platform: "linux",
    arch: "x64",
    root: "/nowhere",
    suites: [{ file: "missing.test.mjs", label: "m" }]
  });
  assert.equal(report.packageVersion, "9.9.9");
  assert.equal(report.hostVersionHint, null);
  assert.equal(report.platform, "linux x64");
  assert.equal(report.suites.length, 1);
  assert.equal(report.suites[0].status, "not-run");
});

test("compat cli writes markdown, prints the summary and returns 0", () => {
  const dir = scratch();
  try {
    const out = join(dir, "out", "compatibility.md");
    const logged = [];
    const code = compatCli(["--out", out], {
      root: dir,
      buildReport: () => ({ ...renderableReport(), suites: [suiteResult()] }),
      log: (line) => logged.push(line),
      error: () => {}
    });
    assert.equal(code, 0);
    const written = readFileSync(out, "utf8");
    assert.ok(written.startsWith(MARKER + "\n"));
    assert.match(written, /本文件由 .npm run compat:report. 从真实执行的契约测试生成/u);
    assert.equal(logged[0], "compat-report: wrote " + out);
    assert.ok(logged[1].includes("test/x.test.mjs: pass"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compat cli prints JSON only in --json mode and returns 0", () => {
  const dir = scratch();
  try {
    const out = join(dir, "compatibility.md");
    const logged = [];
    const code = compatCli(["--json", "--out", out], {
      root: dir,
      buildReport: () => ({ ...renderableReport(), suites: [suiteResult()] }),
      log: (line) => logged.push(line),
      error: () => {}
    });
    assert.equal(code, 0);
    assert.equal(logged.length, 1);
    assert.equal(JSON.parse(logged[0]).scriptVersion, REPORT_VERSION);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compat cli reports a write failure and a failing suite", () => {
  const dir = scratch();
  try {
    const failures = [];
    const writeFailure = compatCli([], {
      root: dir,
      buildReport: () => ({ ...renderableReport(), suites: [suiteResult()] }),
      write: () => { throw new Error("disk full"); },
      log: () => {},
      error: (line) => failures.push(line)
    });
    assert.equal(writeFailure, 1);
    assert.match(failures[0], /cannot write .*disk full/u);
    const failingSuite = compatCli([], {
      root: dir,
      buildReport: () => ({ ...renderableReport(), suites: [suiteResult({ status: "fail", reason: "nope" })] }),
      write: () => {},
      log: () => {},
      error: () => {}
    });
    assert.equal(failingSuite, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the default suite list names every verified evidence suite", () => {
  assert.deepEqual(SUITES.map((suite) => suite.file), [
    "test/dsh-contract.test.mjs",
    "test/dsh-integration.test.mjs",
    "test/dsh-engines-range.test.mjs",
    "test/dsh-tools-integration.test.mjs",
    "test/panel.test.mjs",
    "test/client-panel.test.mjs"
  ]);
});

test("diagnose formatReport renders JSON or the human summary", () => {
  const report = healthyReport();
  assert.equal(JSON.parse(formatReport(report, false)).skills, 45);
  const human = formatReport(report, true);
  assert.match(human, /OpenGIS 技能包诊断（opengis-skill 1\.2\.3）/u);
  assert.match(human, /DSH 版本探测：0\.2\.2-rc\.5/u);
  assert.match(human, /结论：健康/u);
});

test("diagnose renderHuman lists every problem class", () => {
  const human = renderHuman({
    ...healthyReport(),
    healthy: false,
    hostVersionHint: null,
    missing: ["gdal"],
    degraded: [{ skill: "jts", reason: "adaptation-missing" }],
    danglingRefs: [{ from: "a", ref: "b" }],
    hashMismatch: ["gdal"],
    problems: ["boom"]
  });
  assert.match(human, /缺失技能：gdal/u);
  assert.match(human, /降级技能：jts/u);
  assert.match(human, /悬空引用：a → b/u);
  assert.match(human, /哈希不符：gdal/u);
  assert.match(human, /内部问题：boom/u);
  assert.match(human, /未探测到/u);
  assert.match(human, /结论：存在问题/u);
});

test("diagnose cli returns 0 for a healthy report and 1 for an unhealthy one", () => {
  const logged = [];
  const healthy = diagnoseCli([], { diagnose: healthyReport, log: (line) => logged.push(line) });
  assert.equal(healthy, 0);
  assert.equal(JSON.parse(logged[0]).healthy, true);
  const sick = diagnoseCli(["--human"], { diagnose: () => ({ ...healthyReport(), healthy: false }), log: (line) => logged.push(line) });
  assert.equal(sick, 1);
	assert.match(logged[1], /结论：存在问题/u);
});

test("diagnose renderHuman lists runtimes, missing runtimes and preference counts", () => {
	const human = renderHuman({
		...healthyReport(),
		packages: undefined,
		runtimes: {
			python: { found: true, source: "known-dir", path: "C:/Python/python.exe", version: "3.12.16" },
			"qgis-ltr": { found: true, source: "config", path: "C:/QGIS/apps/qgis-ltr/bin/qgis_process.exe", version: "3.44.17" },
			docker: { found: false, source: "missing", path: null, version: null },
			java: { found: false, source: "missing", path: null, version: null }
		},
		preferences: { file: "C:/prefs.json", count: 3, runtimes: { python: {} }, tools: {}, runtimeCount: 1 }
	});
	assert.match(human, /可用运行时\/套装：python\(known-dir，C:\/Python\/python\.exe，v3\.12\.16\)、qgis-ltr\(config，C:\/QGIS\/apps\/qgis-ltr\/bin\/qgis_process\.exe，v3\.44\.17\)/u);
	assert.match(human, /未发现运行时\/套装：docker、java/u);
	assert.match(human, /已记住 3 项：运行时 1、工具 2/u);
	// Older reports without runtimes or with a count only still render.
	const legacy = renderHuman({ ...healthyReport(), preferences: { file: null, count: 2, runtimes: {}, tools: {} } });
	assert.match(legacy, /确认偏好：未定位（已记住 2 项：运行时 0、工具 2）/u);
	const noFound = renderHuman({ ...healthyReport(), runtimes: { docker: { found: false, source: "missing", path: null, version: null } } });
	assert.equal(noFound.includes("可用运行时/套装"), false);
	assert.match(noFound, /未发现运行时\/套装：docker/u);
});
test("both CLIs run through their entry-point guards with a real spawn", () => {
  const compat = spawnSync(process.execPath, [resolve(here, "../scripts/compat-report.mjs"), "--out", join(tmpdir(), "compat-entry.md"), "--json"], {
    cwd: root, encoding: "utf8", env: { ...process.env, DSH_SKIP_INTEGRATION: "1" }
  });
  assert.equal(compat.status, 0, compat.stderr);
  assert.equal(JSON.parse(compat.stdout).scriptVersion, REPORT_VERSION);
  const diagnose = spawnSync(process.execPath, [resolve(here, "../scripts/diagnose.mjs"), "--human"], { cwd: root, encoding: "utf8" });
  assert.match(diagnose.stdout, /OpenGIS 技能包诊断/u);
  assert.equal(diagnose.status, 0);
});

test("compat cli rejects missing --out values and unknown flags without writing", () => {
  for (const invocation of [["--out"], ["--out", "--json"], ["--bogus"], ["positional"], ["--out=x"]]) {
    assert.throws(() => parseCompatArguments(invocation), CompatUsageError, JSON.stringify(invocation));
  }
  assert.deepEqual(parseCompatArguments([]), { out: undefined, json: false, help: false });
  assert.deepEqual(parseCompatArguments(["--out", "x.md", "--json"]), { out: "x.md", json: true, help: false });
  assert.equal(parseCompatArguments(["--help"]).help, true);
  const dir = scratch();
  try {
    const written = [];
    const errors = [];
    const built = [];
    const deps = {
      root: dir,
      buildReport: () => {
        built.push(true);
        return { ...renderableReport(), suites: [suiteResult()] };
      },
      write: (file, text) => written.push([file, text]),
      log: () => {},
      error: (line) => errors.push(line)
    };
    for (const invocation of [["--out"], ["--out", "--json"], ["--bogus"]]) {
      assert.equal(compatCli(invocation, deps), 2, JSON.stringify(invocation));
      assert.ok(errors.some((line) => line.startsWith("compat-report: ")));
      assert.ok(errors.some((line) => line.startsWith("Usage: node scripts/compat-report.mjs")));
    }
    assert.deepEqual(written, [], "a bad invocation must never write the default docs/compatibility.md");
    assert.deepEqual(built, [], "a bad invocation must not run any evidence suite");
    const helpLogged = [];
    assert.equal(compatCli(["--help"], { ...deps, log: (line) => helpLogged.push(line) }), 0);
    assert.ok(helpLogged[0].startsWith("Usage: node scripts/compat-report.mjs"));
    assert.equal(built.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compat cli entry point exits 2 on a missing --out value and writes nothing", () => {
  const dir = scratch();
  try {
    const result = spawnSync(process.execPath, [resolve(here, "../scripts/compat-report.mjs"), "--out"], {
      cwd: dir, encoding: "utf8"
    });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /compat-report: --out requires a path value/u);
    assert.match(result.stderr, /Usage: node scripts\/compat-report\.mjs/u);
    const unknown = spawnSync(process.execPath, [resolve(here, "../scripts/compat-report.mjs"), "--bogus"], {
      cwd: dir, encoding: "utf8"
    });
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown argument: --bogus/u);
    assert.equal(existsSync(join(dir, "docs")), false, "no default report may be written");
    const help = spawnSync(process.execPath, [resolve(here, "../scripts/compat-report.mjs"), "--help"], {
      cwd: dir, encoding: "utf8"
    });
    assert.equal(help.status, 0, help.stdout + help.stderr);
    assert.match(help.stdout, /Usage: node scripts\/compat-report\.mjs/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("diagnose cli rejects unknown flags and supports --help without running the probe", () => {
  for (const invocation of [["--bogus"], ["json"], ["--human", "--typo"]]) {
    assert.throws(() => parseDiagnoseArguments(invocation), DiagnoseUsageError, JSON.stringify(invocation));
  }
  assert.deepEqual(parseDiagnoseArguments([]), { human: false, help: false });
  assert.deepEqual(parseDiagnoseArguments(["--human"]), { human: true, help: false });
  let probes = 0;
  const errors = [];
  const logged = [];
  const deps = {
    diagnose: () => {
      probes += 1;
      return healthyReport();
    },
    log: (line) => logged.push(line),
    error: (line) => errors.push(line)
  };
  assert.equal(diagnoseCli(["--bogus"], deps), 2);
  assert.equal(probes, 0, "a bad invocation must not run diagnose()");
  assert.ok(errors.some((line) => line.startsWith("diagnose: unknown argument: --bogus")));
  assert.ok(errors.some((line) => line.startsWith("Usage: node scripts/diagnose.mjs")));
  assert.equal(diagnoseCli(["--help"], deps), 0);
  assert.equal(probes, 0);
  assert.ok(logged[0].startsWith("Usage: node scripts/diagnose.mjs"));
  assert.equal(diagnoseCli(["--human"], deps), 0);
  assert.equal(probes, 1);
  const result = spawnSync(process.execPath, [resolve(here, "../scripts/diagnose.mjs"), "--bogus"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /unknown argument: --bogus/u);
  const help = spawnSync(process.execPath, [resolve(here, "../scripts/diagnose.mjs"), "--help"], { cwd: root, encoding: "utf8" });
  assert.equal(help.status, 0, help.stdout + help.stderr);
  assert.match(help.stdout, /Usage: node scripts\/diagnose\.mjs/u);
});

test("check-adaptations and check-citations CLIs reject unknown flags and treat --help as usage", () => {
  assert.deepEqual(parseAdaptationsArguments(["gdal", "jts"]), { help: false, names: ["gdal", "jts"] });
  assert.deepEqual(parseAdaptationsArguments(["--help"]), { help: true, names: [] });
  for (const invocation of [["--bogus"], ["-x"], ["gdal", "--nope"]]) {
    assert.throws(() => parseAdaptationsArguments(invocation), /unknown argument/u, JSON.stringify(invocation));
  }
  assert.deepEqual(parseCitationsArguments(["--strict"]), { strict: true, help: false });
  assert.deepEqual(parseCitationsArguments(["--help"]), { strict: false, help: true });
  for (const invocation of [["--strict", "--stric"], ["positional"]]) {
    assert.throws(() => parseCitationsArguments(invocation), /unknown argument/u, JSON.stringify(invocation));
  }
  const sink = () => {
    const lines = [];
    return { lines, log: (line) => lines.push("log:" + line), error: (line) => lines.push("err:" + line) };
  };
  const adaptationsOut = sink();
  assert.equal(adaptationsCli(["--help"], { out: adaptationsOut }), 0);
  assert.ok(adaptationsOut.lines[0].startsWith("log:Usage: node scripts/check-adaptations.mjs"));
  const adaptationsBad = sink();
  assert.equal(adaptationsCli(["--bogus"], { out: adaptationsBad }), 2);
  assert.ok(adaptationsBad.lines.some((line) => line.startsWith("err:check-adaptations: unknown argument: --bogus")));
  assert.ok(adaptationsBad.lines.some((line) => line.startsWith("err:Usage:")));
  assert.equal(adaptationsBad.lines.some((line) => line.startsWith("log:")), false, "a bad flag must not run the check");
  const citationsOut = sink();
  assert.equal(citationsCli(["--help"], { out: citationsOut }), 0);
  assert.ok(citationsOut.lines[0].startsWith("log:Usage: node scripts/check-citations.mjs"));
  const citationsBad = sink();
  assert.equal(citationsCli(["--stric"], { out: citationsBad }), 2);
  assert.ok(citationsBad.lines.some((line) => line.startsWith("err:check-citations: unknown argument: --stric")));
  assert.ok(citationsBad.lines.some((line) => line.startsWith("err:Usage:")));
  const adaptations = spawnSync(process.execPath, [resolve(here, "../scripts/check-adaptations.mjs"), "--help"], { cwd: root, encoding: "utf8" });
  assert.equal(adaptations.status, 0, adaptations.stdout + adaptations.stderr);
  assert.match(adaptations.stdout, /Usage: node scripts\/check-adaptations\.mjs/u);
  const adaptationsUnknown = spawnSync(process.execPath, [resolve(here, "../scripts/check-adaptations.mjs"), "--bogus"], { cwd: root, encoding: "utf8" });
  assert.equal(adaptationsUnknown.status, 2, adaptationsUnknown.stdout + adaptationsUnknown.stderr);
  assert.match(adaptationsUnknown.stderr, /unknown argument: --bogus/u);
  const citations = spawnSync(process.execPath, [resolve(here, "../scripts/check-citations.mjs"), "--stric"], { cwd: root, encoding: "utf8" });
  assert.equal(citations.status, 2, citations.stdout + citations.stderr);
  assert.match(citations.stderr, /unknown argument: --stric/u);
  assert.equal(citations.stdout.trim(), "", "an unknown flag must not print a passing summary");
});
