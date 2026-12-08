import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { run as runAdaptations } from "../scripts/check-adaptations.mjs";
import { run as runCitations } from "../scripts/check-citations.mjs";

const SKILL = "---\nname: alpha\ndescription: Use when testing\nlicense: MIT\nmetadata:\n  category: gis\n  tags: [a, b, c, d, e]\n---\n\n# Alpha\n\n正文。\n";
const COMMON = "## DeepSeek Harness 通用约定\n\n" + "- **加载与引用**：`skill`\n- **执行环境**：`bash`\n- **先探测版本**：`gdalinfo --version`\n- **验证产物**：`ls`\n- **风险与权限**：只读\n";

function repo() {
  const base = mkdtempSync(join(tmpdir(), "check-run-"));
  mkdirSync(join(base, "assets", "alpha"), { recursive: true });
  writeFileSync(join(base, "assets", "alpha", "SKILL.md"), SKILL);
  mkdirSync(join(base, "adaptations"), { recursive: true });
  return base;
}

const sink = () => {
  const lines = [];
  return { lines, log: (line) => lines.push(String(line)), error: (line) => lines.push("ERR " + line) };
};

test("check-adaptations run reports a missing adaptation and exits 1", () => {
  const base = repo();
  try {
    const out = sink();
    const code = runAdaptations(base, [], out);
    assert.equal(code, 1);
    assert.ok(out.lines.some((line) => line.includes("ERR   error: adaptations/common.md: missing")));
    assert.ok(out.lines.some((line) => line.includes("ERR   error: adaptations/alpha.md: missing")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("check-adaptations run prints a per-file line for a present adaptation", () => {
  const base = repo();
  try {
    writeFileSync(join(base, "adaptations", "common.md"), COMMON);
    writeFileSync(join(base, "adaptations", "alpha.md"), "## DeepSeek Harness 使用建议\n\n- **加载与引用**：`skill`\n");
    const out = sink();
    const code = runAdaptations(base, ["alpha"], out);
    assert.equal(code, 1, out.lines.join("\n"));
    assert.ok(out.lines.some((line) => /^alpha: \d+ chars, \d+ problem\(s\)$/u.test(line)));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("check-citations run reports missing adaptations and honours strict warnings", () => {
  const base = repo();
  try {
    const out = sink();
    assert.equal(runCitations(base, false, out), 1);
    assert.ok(out.lines.some((line) => line.includes("ERR   error: adaptations/alpha.md: missing; run npm run validate")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("check-citations run with no missing adaptation and no warnings exits 0", () => {
  const base = repo();
  try {
    writeFileSync(join(base, "adaptations", "alpha.md"), "## DeepSeek Harness 使用建议\n\n无引用。\n");
    const out = sink();
    const code = runCitations(base, true, out);
    assert.equal(code, 0, out.lines.join("\n"));
    assert.ok(out.lines.some((line) => line.startsWith("check-citations: 1 adaptation(s) checked against 1 skill(s), 0 error(s), 0 warning(s)")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
test("the default sinks write to the console", async () => {
  const { defaultSink: adaptationsSink } = await import("../scripts/check-adaptations.mjs");
  const { defaultSink: citationsSink } = await import("../scripts/check-citations.mjs");
  const savedLog = console.log;
  const savedError = console.error;
  const seen = [];
  try {
    console.log = (line) => seen.push("log:" + line);
    console.error = (line) => seen.push("err:" + line);
    adaptationsSink().log("one");
    adaptationsSink().error("two");
    citationsSink().log("three");
    citationsSink().error("four");
  } finally {
    console.log = savedLog;
    console.error = savedError;
  }
  assert.deepEqual(seen, ["log:one", "err:two", "log:three", "err:four"]);
});
