import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import {
  adaptationEntryProblems,
  adaptationLine,
  adaptationPath,
  adaptationSummary,
  citationCoverageErrors,
  citationSummary,
  coverageProblems,
  normalizeAdaptationText
} from "../scripts/check-core.mjs";
import { SKILL_HEADING } from "../lib/adaptations.js";

test("normalizeAdaptationText normalizes CRLF and trims", () => {
  assert.equal(normalizeAdaptationText("  a\r\nb\r\n"), "a\nb");
  assert.equal(normalizeAdaptationText("x\ny"), "x\ny");
  assert.equal(normalizeAdaptationText(undefined), "undefined");
});

test("adaptationEntryProblems reports a missing file", () => {
  assert.deepEqual(adaptationEntryProblems("gdal", undefined, () => []), ["adaptations/gdal.md: missing"]);
});

test("adaptationEntryProblems adds a heading diagnostic only when none was reported", () => {
  const noHeading = adaptationEntryProblems("gdal", "# wrong", () => ["adaptations/gdal.md: too short"]);
  assert.deepEqual(noHeading, ["adaptations/gdal.md: wrong heading", "adaptations/gdal.md: too short"]);
  const already = adaptationEntryProblems("gdal", "# wrong", () => ["adaptations/gdal.md: must start with \"x\""]);
  assert.deepEqual(already, ["adaptations/gdal.md: must start with \"x\""]);
  const good = adaptationEntryProblems("gdal", SKILL_HEADING + "\n", () => []);
  assert.deepEqual(good, []);
});

test("coverageProblems reports the missing common file, missing and orphan adaptations", () => {
  const expected = new Set(["a", "b"]);
  const present = new Set(["b", "ghost"]);
  const problems = coverageProblems(expected, present, undefined, () => ["unused"]);
  assert.deepEqual(problems, [
    "adaptations/common.md: missing",
    "adaptations/a.md: missing",
    "adaptations/ghost.md: no matching skill under assets/"
  ]);
});

test("coverageProblems includes common problems when the file exists", () => {
  const problems = coverageProblems(new Set(), new Set(), "text", () => ["common: too short"]);
  assert.deepEqual(problems, ["common: too short"]);
});

test("citationCoverageErrors reports every skill without a loaded adaptation", () => {
  assert.deepEqual(citationCoverageErrors([{ name: "a" }, { name: "b" }], ["b"]), ["adaptations/a.md: missing; run npm run validate"]);
  assert.deepEqual(citationCoverageErrors([{ name: "a" }], ["a"]), []);
});

test("the report lines are literal", () => {
  assert.equal(adaptationLine("gdal", 1234, []), "gdal: 1234 chars, ok");
  assert.equal(adaptationLine("gdal", 7, [1, 2]), "gdal: 7 chars, 2 problem(s)");
  assert.equal(adaptationSummary(45, 0), "check-adaptations: 45 file(s) checked, 0 problem(s)");
  assert.equal(adaptationSummary(0, 1), "check-adaptations: 0 file(s) checked, 1 problem(s)");
  assert.equal(citationSummary(45, 45, 0, 7), "check-citations: 45 adaptation(s) checked against 45 skill(s), 0 error(s), 7 warning(s)");
});

test("adaptationPath joins the adaptation root and the skill name", () => {
  assert.equal(adaptationPath("repo", "gdal"), join("repo", "gdal.md"));
  assert.match(adaptationPath("repo", "gdal"), /gdal\.md$/u);
});
