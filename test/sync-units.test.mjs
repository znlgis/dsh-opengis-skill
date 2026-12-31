import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkManifest,
  checkManifestFiles,
  checkReadme,
  checkSourceDirectory,
  compareSkill,
  copySkillDirectory,
  parseArguments,
  pathParts,
  pathsFor,
  pruneAssets,
  readManifest,
  readReadme,
  resolveExpectedCommit,
  resolveFrom,
  run,
  runCheck,
  runSync
} from "../scripts/sync-opengis-skills.mjs";

/**
 * Capture the three console channels for one test and always restore them.
 *
 * The CLI entry points write through console.log/warn/error, so a test that
 * replaces only some of them leaks the replacement into later files. The
 * helper restores all three in finally, even when an assertion fails.
 */
function withCapturedConsole(body) {
  const original = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  const record = (line) => lines.push(String(line));
  console.log = record;
  console.warn = record;
  console.error = record;
  try {
    body(lines);
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  }
  return lines;
}

test("withCapturedConsole restores every console channel, even after a failure", () => {
  const original = { log: console.log, warn: console.warn, error: console.error };
  const lines = withCapturedConsole((captured) => {
    console.log("out");
    console.warn("warn");
    console.error("err");
    assert.deepEqual(captured, ["out", "warn", "err"]);
  });
  assert.deepEqual(lines, ["out", "warn", "err"]);
  assert.equal(console.log, original.log);
  assert.equal(console.warn, original.warn);
  assert.equal(console.error, original.error);
  assert.throws(() => withCapturedConsole(() => assert.fail("boom")), /boom/u);
  assert.equal(console.log, original.log, "console.log must be restored after a throwing body");
  assert.equal(console.warn, original.warn, "console.warn must be restored after a throwing body");
  assert.equal(console.error, original.error, "console.error must be restored after a throwing body");
});

test("parseArguments defaults, flags and --from forms", () => {
  assert.deepEqual(parseArguments([]), { options: { check: false, expectedCommit: undefined, from: undefined } });
  assert.deepEqual(parseArguments(["--check", "--from", "up"]).options, { check: true, expectedCommit: undefined, from: "up" });
  assert.deepEqual(parseArguments(["--from=up"]).options, { check: false, expectedCommit: undefined, from: "up" });
  const commit = "a".repeat(40);
  assert.deepEqual(parseArguments(["--check", "--expected-commit", commit]).options.expectedCommit, commit);
  assert.deepEqual(parseArguments(["--check", "--expected-commit=" + commit]).options.expectedCommit, commit);
});

test("parseArguments rejects malformed invocations", () => {
  assert.deepEqual(parseArguments(["--from"]), { error: "--from requires a path value" });
  assert.deepEqual(parseArguments(["--from", "--check"]), { error: "--from requires a path value" });
  assert.deepEqual(parseArguments(["--from="]), { error: "--from requires a path value" });
  assert.deepEqual(parseArguments(["--expected-commit"]), { error: "--expected-commit requires a commit value" });
  assert.deepEqual(parseArguments(["--expected-commit="]), { error: "--expected-commit requires a commit value" });
  assert.deepEqual(parseArguments(["--bogus"]), { error: "unknown argument \"--bogus\"" });
  const commit = "b".repeat(40);
  assert.deepEqual(parseArguments(["--expected-commit", commit]), { error: "--expected-commit is only valid with --check" });
  assert.deepEqual(parseArguments(["--check", "--expected-commit", "abc"]), { error: "--expected-commit must be a 40-character lowercase hexadecimal SHA-1" });
});

test("resolveFrom prefers the flag, then the environment, then the sibling checkout", () => {
  const saved = process.env.OPENGIS_SKILLS_DIR;
  try {
    delete process.env.OPENGIS_SKILLS_DIR;
    assert.match(resolveFrom(undefined), /opengis-skills$/u);
    process.env.OPENGIS_SKILLS_DIR = "";
    assert.match(resolveFrom(undefined), /opengis-skills$/u);
    process.env.OPENGIS_SKILLS_DIR = "from-env";
    assert.match(resolveFrom(undefined), /from-env$/u);
    assert.match(resolveFrom("explicit"), /explicit$/u);
  } finally {
    if (saved === undefined) delete process.env.OPENGIS_SKILLS_DIR;
    else process.env.OPENGIS_SKILLS_DIR = saved;
  }
});

test("resolveExpectedCommit reads the flag first, else the environment", () => {
  const commit = "c".repeat(40);
  const saved = process.env.OPENGIS_SKILLS_EXPECTED_COMMIT;
  try {
    delete process.env.OPENGIS_SKILLS_EXPECTED_COMMIT;
    assert.equal(resolveExpectedCommit(undefined), undefined);
    assert.equal(resolveExpectedCommit(commit), commit);
    process.env.OPENGIS_SKILLS_EXPECTED_COMMIT = commit;
    assert.equal(resolveExpectedCommit(undefined), commit);
    process.env.OPENGIS_SKILLS_EXPECTED_COMMIT = "";
    assert.equal(resolveExpectedCommit(undefined), undefined);
    process.env.OPENGIS_SKILLS_EXPECTED_COMMIT = "short";
    assert.throws(() => resolveExpectedCommit(undefined), /40-character lowercase hexadecimal SHA-1/u);
  } finally {
    if (saved === undefined) delete process.env.OPENGIS_SKILLS_EXPECTED_COMMIT;
    else process.env.OPENGIS_SKILLS_EXPECTED_COMMIT = saved;
  }
});

test("pathParts splits a relative path into components", () => {
  assert.deepEqual(pathParts("a/b/c.md"), ["a", "b", "c.md"]);
  assert.deepEqual(pathParts("c.md"), ["c.md"]);
});

test("checkSourceDirectory reports skill dirs without SKILL.md and ignores plain files", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-units-"));
  try {
    assert.deepEqual(checkSourceDirectory(dir), []);
    writeFileSync(join(dir, "index.md"), "category index\n");
    assert.deepEqual(checkSourceDirectory(dir), []);
    mkdirSync(join(dir, "good"));
    writeFileSync(join(dir, "good", "SKILL.md"), "---\nname: good\n---\n");
    assert.deepEqual(checkSourceDirectory(dir), []);
    mkdirSync(join(dir, "bad"));
    assert.deepEqual(checkSourceDirectory(dir), ["gis/bad: missing SKILL.md"]);
    assert.throws(() => checkSourceDirectory(join(dir, "nope")), /ENOENT/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkManifestFiles reports a missing map and non-object values", () => {
  assert.deepEqual(checkManifestFiles(null), ["upstream.json: files map is missing; run npm run sync"]);
  assert.deepEqual(checkManifestFiles([]), ["upstream.json: files map is missing; run npm run sync"]);
  assert.deepEqual(checkManifestFiles("x"), ["upstream.json: files map is missing; run npm run sync"]);
});

test("checkManifest validates schema, commit format and skill count", () => {
  const skills = [{ name: "a" }, { name: "b" }];
  assert.deepEqual(checkManifest({ error: "boom" }, skills), ["boom"]);
  assert.deepEqual(checkManifest({ manifest: null }, skills), ["upstream.json: root value must be a JSON object"]);
  const base = {
    schemaVersion: 1,
    hashAlgorithm: "sha256",
    commit: "d".repeat(40),
    skillCount: 2,
    skills: ["a", "b"],
    repository: "https://github.com/znlgis/opengis-skills",
    files: {}
  };
  const problems = checkManifest({ manifest: { ...base, schemaVersion: 2, hashAlgorithm: "md5", commit: "zzz", skillCount: 1, skills: ["a"] } }, skills);
  assert.ok(problems.some((line) => line.includes("schemaVersion must be 1")));
  assert.ok(problems.some((line) => line.includes("hashAlgorithm must be")));
  assert.ok(problems.some((line) => line.includes("commit must be a 40-character")));
  assert.ok(problems.some((line) => line.includes("skillCount")));
});
test("runSync writes assets, the manifest and the README inside an injected root", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-e2e-"));
  try {
    const upstream = join(base, "upstream");
    mkdirSync(join(upstream, "gis", "alpha"), { recursive: true });
    writeFileSync(join(upstream, "gis", "alpha", "SKILL.md"), "---\nname: alpha\ndescription: Use when testing\n---\nbody\r\n");
    execFileSync("git", ["init", "-q"], { cwd: upstream });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "add", "."], { cwd: upstream });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "init"], { cwd: upstream });
    const repo = join(base, "repo");
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "README.md"), [
      "<!-- skills:count:start -->",
      "0",
      "<!-- skills:count:end -->",
      "<!-- skills:start -->",
      "<!-- skills:end -->",
      ""
    ].join("\n"));
    mkdirSync(join(repo, "assets", "stale"), { recursive: true });
    writeFileSync(join(repo, "assets", "stray.txt"), "x");
    const paths = pathsFor(repo);
    const skills = [{ name: "alpha", directory: join(upstream, "gis", "alpha"), description: "Use when testing sync", metadata: { category: "test", tags: ["a", "b", "c", "d", "e"] } }];
    const code = runSync(upstream, skills, paths);
    assert.equal(code, 0);
    assert.equal(existsSync(join(repo, "assets", "alpha", "SKILL.md")), true);
    assert.equal(existsSync(join(repo, "assets", "stale")), false);
    assert.equal(existsSync(join(repo, "assets", "stray.txt")), false);
    const manifest = JSON.parse(readFileSync(join(repo, "upstream.json"), "utf8"));
    assert.equal(manifest.skillCount, 1);
    assert.equal(manifest.commit.length, 40);
    assert.match(readFileSync(join(repo, "README.md"), "utf8"), /alpha/u);
    assert.equal(checkReadme(skills, paths).length, 0);
    assert.equal(runCheck(upstream, skills, manifest.commit, paths), 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("runCheck reports drift between the injected root and the upstream checkout", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-drift-"));
  try {
    const upstream = join(base, "upstream");
    mkdirSync(join(upstream, "gis", "alpha"), { recursive: true });
    writeFileSync(join(upstream, "gis", "alpha", "SKILL.md"), "---\nname: alpha\ndescription: Use when testing\n---\nbody\n");
    execFileSync("git", ["init", "-q"], { cwd: upstream });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "add", "."], { cwd: upstream });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "init"], { cwd: upstream });
    const repo = join(base, "repo");
    mkdirSync(join(repo, "assets"), { recursive: true });
    const paths = pathsFor(repo);
    const skills = [{ name: "alpha", directory: join(upstream, "gis", "alpha") }];
    const problems = runCheck(upstream, skills, undefined, paths);
    assert.equal(problems, 1);
    mkdirSync(join(repo, "assets", "alpha"), { recursive: true });
    writeFileSync(join(repo, "assets", "alpha", "SKILL.md"), readFileSync(join(upstream, "gis", "alpha", "SKILL.md")));
    assert.ok(compareSkill(skills[0], paths).length > 0 || checkReadme(skills, paths).length > 0);
    writeFileSync(join(repo, "README.md"), "no markers\n");
    assert.ok(checkReadme(skills, paths)[0].includes("README.md"));
    assert.deepEqual(readManifest(paths), { error: "upstream.json: missing; run npm run sync" });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readReadme and pruneAssets fail or no-op on the documented edges", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-edge-"));
  try {
    const paths = pathsFor(base);
    assert.deepEqual(pruneAssets(new Set(["keep"]), paths), []);
    assert.throws(() => readReadme(paths), /README\.md is missing/u);
    writeFileSync(join(base, "README.md"), "no generated markers\n");
    assert.throws(() => readReadme(paths), /README\.md/u);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("pathParts and copySkillDirectory normalize text to LF", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-copy-"));
  try {
    const source = join(base, "src");
    mkdirSync(join(source, "nested"), { recursive: true });
    writeFileSync(join(source, "nested", "a.md"), "a\r\nb\r\n");
    const target = join(base, "dst");
    copySkillDirectory(source, target);
    assert.equal(readFileSync(join(target, "nested", "a.md"), "utf8"), "a\nb\n");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
test("run handles --help, bad arguments and a missing gis directory without touching the real repo", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-run-"));
  const originalLog = console.log;
  try {
    withCapturedConsole((logs) => {
      assert.equal(run(["--help"], pathsFor(base)), 0);
      assert.ok(logs.some((line) => line.startsWith("sync-opengis-skills: usage:")));
      assert.equal(run(["--bogus"], pathsFor(base)), 1);
      assert.ok(logs.some((line) => line.startsWith("sync-opengis-skills: unknown argument")));
      const empty = join(base, "empty-upstream");
      mkdirSync(empty, { recursive: true });
      assert.equal(run(["--from", empty], pathsFor(base)), 1);
      assert.ok(logs.some((line) => line.includes("no \"gis/\" directory")));
      const invalid = join(base, "invalid-upstream");
      mkdirSync(join(invalid, "gis", "broken"), { recursive: true });
      assert.equal(run(["--from", invalid], pathsFor(base)), 1);
      assert.ok(logs.some((line) => line.includes("invalid upstream")));
    });
    assert.equal(console.log, originalLog, "console.log must be restored");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readManifest and checkReadme report malformed inputs", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-bad-"));
  try {
    const paths = pathsFor(base);
    writeFileSync(join(base, "upstream.json"), "{not json");
    const manifest = readManifest(paths);
    assert.ok(manifest.error.startsWith("upstream.json: invalid JSON: "));
    writeFileSync(join(base, "README.md"), "<!-- skills:count:start -->\n<!-- skills:count:start -->\n<!-- skills:count:end -->\n<!-- skills:start -->\n<!-- skills:end -->\n");
    assert.ok(checkReadme([], paths)[0].includes("README.md"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("compareSkill reports a missing vendored directory and a file-set mismatch", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-cmp-"));
  try {
    const source = join(base, "src");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "SKILL.md"), "x");
    const paths = pathsFor(base);
    const problems = compareSkill({ name: "alpha", directory: source }, paths);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /missing from assets/u);
    mkdirSync(join(paths.assetsRoot, "alpha"), { recursive: true });
    writeFileSync(join(paths.assetsRoot, "alpha", "extra.md"), "y");
    const drift = compareSkill({ name: "alpha", directory: source }, paths);
    assert.ok(drift.some((line) => line.includes("missing file SKILL.md")));
    assert.ok(drift.some((line) => line.includes("unexpected file extra.md")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
test("readReadme accepts a well formed README and returns its text", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-readme-"));
  try {
    const paths = pathsFor(base);
    const valid = [
      "<!-- skills:count:start -->",
      "1",
      "<!-- skills:count:end -->",
      "<!-- skills:start -->",
      "| x |",
      "<!-- skills:end -->",
      ""
    ].join("\n");
    writeFileSync(join(base, "README.md"), valid);
    assert.equal(readReadme(paths), valid);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("checkManifestFiles reports a missing asset and an unlisted asset", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-files-"));
  try {
    const paths = pathsFor(base);
    mkdirSync(join(base, "assets"), { recursive: true });
    writeFileSync(join(base, "assets", "a.md"), "x");
    const actualHash = createHash("sha256").update("x").digest("hex");
    assert.deepEqual(checkManifestFiles({ "a.md": actualHash }, paths), []);
    const missing = checkManifestFiles({ "b.md": actualHash }, paths);
    assert.ok(missing.some((line) => line.includes("lists missing asset")));
    assert.ok(missing.some((line) => line.includes("is not listed in the files map")));
    const mismatch = checkManifestFiles({ "a.md": "0".repeat(64) }, paths);
    assert.ok(mismatch.some((line) => line.includes("SHA-256 mismatch")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
test("runCheck reports a stale asset directory, a stray root file and an unverifiable pin", () => {
  const base = mkdtempSync(join(tmpdir(), "sync-check-"));
  const original = { log: console.log, warn: console.warn, error: console.error };
  try {
    withCapturedConsole((logs) => {
      const upstream = join(base, "upstream");
      mkdirSync(join(upstream, "gis", "alpha"), { recursive: true });
      writeFileSync(join(upstream, "gis", "alpha", "SKILL.md"), "x");
      const repo = join(base, "repo");
      const paths = pathsFor(repo);
      mkdirSync(join(repo, "assets", "ghost"), { recursive: true });
      writeFileSync(join(repo, "assets", "stray.txt"), "x");
      const skills = [{ name: "alpha", directory: join(upstream, "gis", "alpha"), description: "Use when x", metadata: { category: "t", tags: ["a", "b", "c", "d", "e"] } }];
      assert.equal(runCheck(upstream, skills, undefined, paths), 1);
      assert.equal(runCheck(upstream, skills, "e".repeat(40), paths), 1);
      assert.ok(logs.some((line) => line.includes("no longer exists in the source catalog")));
      assert.ok(logs.some((line) => line.includes("unexpected file at the assets root")));
      assert.ok(logs.some((line) => line.includes("cannot verify the expected commit")));
    });
    assert.equal(console.log, original.log, "console.log must be restored");
    assert.equal(console.warn, original.warn, "console.warn must be restored");
    assert.equal(console.error, original.error, "console.error must be restored");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("pathsFor derives the three repository paths from one root", () => {
  const base = join("some", "repo");
  const paths = pathsFor(base);
  assert.equal(paths.root, base);
  assert.equal(paths.assetsRoot, join(base, "assets"));
  assert.equal(paths.readmeFile, join(base, "README.md"));
  assert.equal(paths.upstreamFile, join(base, "upstream.json"));
  assert.equal(pathsFor(base).root, base);
});
