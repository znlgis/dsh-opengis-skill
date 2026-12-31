import assert from "node:assert/strict";
import test from "node:test";

import {
  ADAPTATION_DIRECTORY,
  COMMON_FILE,
  COMMON_HEADING,
  CONCRETE_LABELS,
  CORE_TOOLS,
  DEGRADE_ADAPTATION_MISSING,
  DSH_TOOLS,
  MIN_NESTED_BULLETS,
  MIN_NESTED_LABELS,
  OPTIONAL_TOOLS,
  REQUIRED_LABELS,
  SKILL_HEADING,
  SKILL_SEPARATOR
} from "../lib/adaptations.js";
import { GROUP_DESCRIPTIONS, GROUP_IDS, SCENARIO_IDS, SCENARIO_PRESETS } from "../lib/taxonomy.js";

/**
 * The exported constant tables are the contract the renderers and the runtime
 * provider rely on. Asserting them exactly turns every literal inside the
 * tables into an observable behaviour, which is also what makes the
 * string-literal mutants killable.
 */

const snapshot = (value) => JSON.stringify(value);

test("adaptation path and heading constants are exact", () => {
  assert.equal(ADAPTATION_DIRECTORY, "adaptations");
  assert.equal(COMMON_FILE, "common.md");
  assert.equal(COMMON_HEADING, "## DeepSeek Harness 通用约定");
  assert.equal(SKILL_HEADING, "## DeepSeek Harness 使用建议");
  assert.equal(SKILL_SEPARATOR, "\n\n---\n\n");
  assert.equal(DEGRADE_ADAPTATION_MISSING, "adaptation-missing");
});

test("the adaptation check thresholds and labels are exact", () => {
  assert.equal(MIN_NESTED_LABELS, 4);
  assert.equal(MIN_NESTED_BULLETS, 8);
  assert.equal(snapshot([...REQUIRED_LABELS]), snapshot(["加载与引用", "执行环境", "先探测版本", "验证产物", "风险与权限"]));
  assert.equal(snapshot([...CONCRETE_LABELS]), snapshot(["先探测版本", "验证产物"]));
});

test("the harness tool tables are exact and DSH_TOOLS concatenates them", () => {
  assert.equal(snapshot([...CORE_TOOLS]), snapshot([
    "skill", "bash", "pwsh", "read", "write", "edit", "grep", "glob", "read_image",
    "present", "todo_write", "subagent", "subagent_fork", "ask_user_question",
    "job_output", "job_kill", "job_list", "web_fetch", "web_search",
    "send_message", "wait_agent", "list_agents", "team_task_create",
    "team_task_list", "team_task_get", "team_task_update", "create_goal", "get_goal",
    "update_goal", "list_subagent_models"
  ]));
  assert.equal(snapshot([...OPTIONAL_TOOLS]), snapshot([
    "ops_bash", "run_code", "load_workspace_dependencies", "spawn_teammate", "interrupt_agent", "windows_desktop",
    "schedule_create", "schedule_list", "schedule_edit", "schedule_view",
    "list_mcp_resources", "read_mcp_resource", "config_backup", "config_import_plan",
    "config_import_apply", "config_restore", "config_list_snapshots", "config_sync_preview",
    "config_sync_apply", "config_sync_pull", "config_sync_push", "enter_worktree", "exit_worktree"
  ]));
  assert.equal(snapshot([...DSH_TOOLS]), snapshot([...CORE_TOOLS, ...OPTIONAL_TOOLS]));
  assert.equal(Object.isFrozen(CORE_TOOLS), true);
  assert.equal(Object.isFrozen(OPTIONAL_TOOLS), true);
});

test("the taxonomy group ids, scenarios and presets are exact", () => {
  assert.equal(snapshot([...GROUP_IDS]), snapshot(["desktop", "server", "data", "geometry", "web", "dotnet", "java", "pipeline", "meta"]));
  assert.equal(snapshot([...SCENARIO_IDS]), snapshot(["web", "server", "data", "all"]));
  assert.equal(snapshot(Object.keys(SCENARIO_PRESETS)), snapshot(["web", "server", "data", "all"]));
  assert.equal(snapshot(Object.keys(GROUP_DESCRIPTIONS).sort()), snapshot([...GROUP_IDS].sort()));
  assert.equal(snapshot(GROUP_DESCRIPTIONS), snapshot({
    desktop: "QGIS 桌面与桌面端应用",
    server: "服务端发布、目录与 OGC 服务",
    data: "数据读写、栅格与矢量处理、空间数据库",
    geometry: "几何算法与几何库",
    web: "Web / 3D 前端可视化与地图控件",
    dotnet: ".NET 技术栈专用的 GIS 库",
    java: "Java 技术栈专用的 GIS 库",
    pipeline: "流程编排、自动化管线与无人机重建",
    meta: "跨技能的索引与流程总览"
  }));
});
import { LEGAL_FIELDS, LEGAL_METADATA_FIELDS } from "../lib/skill-file.js";
import { SKILL_EXAMPLE, SKILL_POINTER, THREE_PART, TWO_PART } from "../lib/citations.js";
import { SKILL_FILE } from "../lib/catalog.js";
import { PROVIDER_ID } from "../lib/diagnose.js";

test("the skill-file contract tables are exact", () => {
  assert.equal(snapshot([...LEGAL_FIELDS]), snapshot(["name", "description", "license", "metadata", "compatibility", "allowed-tools"]));
  assert.equal(snapshot([...LEGAL_METADATA_FIELDS]), snapshot(["category", "tags"]));
  assert.equal(SKILL_FILE, "SKILL.md");
  assert.equal(PROVIDER_ID, "opengis-skill");
  assert.equal(Object.isFrozen(LEGAL_FIELDS), true);
  assert.equal(Object.isFrozen(LEGAL_METADATA_FIELDS), true);
});

test("the citation patterns have their literal sources and flags", () => {
  assert.equal(SKILL_EXAMPLE.source, "skill\\(\\{\\s*name:\\s*\"([a-z0-9-]+)\"\\s*\\}\\)");
  assert.equal(SKILL_EXAMPLE.flags, "gu");
  assert.equal(THREE_PART.source, "(?<![\\d.])(\\d+\\.\\d+\\.\\d+)(?!\\d)(?!\\.\\d)(?!-[0-9A-Za-z])(?!\\+)");
  assert.equal(TWO_PART.source, "(?<![\\d.])(\\d+\\.\\d+)(?![\\d.])");
  assert.equal(SKILL_POINTER.flags, "gu");
});
