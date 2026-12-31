import assert from "node:assert/strict";
import test from "node:test";
import { DECISION_STATUS, USAGE_BINARIES, confirmedNext, decide, directNext, parseUsageFromTask, planUsage, resolveDesignatedLibrary } from "../lib/advisor.js";
import { normalizeConfig } from "../lib/config.js";
import { RECIPES, extractCapabilities, librariesOfBinary } from "../lib/recipes.js";

const config = normalizeConfig({ tools: {}, prefer: [] });
const snapshot = {
	checkedAt: "2026-12-31T00:00:00.000Z",
	tools: {
		gdal: {
			id: "gdal",
			found: true,
			source: "config",
			root: "C:/OSGeo4W",
			binaries: {
				gdalinfo: { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" },
				ogr2ogr: { path: "C:/OSGeo4W/bin/ogr2ogr.exe", version: "3.13.4" },
				gdalwarp: { path: "C:/OSGeo4W/bin/gdalwarp.exe", version: "3.13.4" }
			},
			env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" },
			checked: ["config"],
			error: null
		},
		qgis: { id: "qgis", found: false, source: "missing", root: null, binaries: {}, env: {}, checked: ["PATH", "python-import"], error: null },
		geopandas: { id: "geopandas", found: true, source: "python-import", root: null, binaries: {}, python: { interpreter: "python", module: "geopandas", version: "1.2.1" }, env: {}, checked: ["python-import"], error: null },
		shapely: { id: "shapely", found: true, source: "python-import", root: null, binaries: {}, python: { interpreter: "python", module: "shapely", version: "2.2.0" }, env: {}, checked: ["python-import"], error: null }
	}
};

test("decision status constants are the exact protocol strings", () => {
	assert.deepEqual({ ...DECISION_STATUS }, { CONFIRM: "needs-confirmation", DIRECT: "direct", INPUT: "needs-input" });
});

test("G1 with no library named scores capability fit and availability", () => {
	const decision = decide({ task: "把这个 Shapefile 转成 GeoPackage", config, snapshot });
	assert.equal(decision.status, "needs-confirmation");
	assert.equal(decision.needsConfirmation, true);
	assert.equal(decision.canDirect, false);
	assert.equal(decision.selected.library, "gdal");
	assert.equal(decision.selected.skill, "gdal");
	assert.equal(decision.selected.mode, "cli");
	assert.equal(decision.selected.usage, "ogr2ogr -f GPKG out.gpkg in.shp");
	assert.equal(decision.selected.binaries.ogr2ogr, "C:/OSGeo4W/bin/ogr2ogr.exe");
	assert.ok(decision.selected.why.some((line) => line.includes("vector-convert")));
	assert.ok(decision.alternatives.length >= 1 && decision.alternatives.length <= 2);
	assert.ok(decision.alternatives.every((alt) => alt.library !== "gdal"), "alternatives must be other libraries");
	assert.ok(decision.alternatives.some((alt) => alt.library === "geopandas" && alt.found === true));
	assert.deepEqual(decision.blockers, []);
});

test("G2 locks the designated library and never promotes another library to primary", () => {
	const decision = decide({ task: "用 GDAL 把这个转 GeoPackage", config, snapshot });
	assert.equal(decision.status, "needs-confirmation");
	assert.equal(decision.selected.library, "gdal");
	assert.equal(decision.selected.skill, "gdal");
	assert.equal(decision.selected.usage, "ogr2ogr -f GPKG out.gpkg in.shp");
	assert.equal(decision.request.library, "gdal");
	assert.ok(decision.alternatives.every((alt) => alt.library !== "gdal"));
	const explicit = decide({ task: "做缓冲区", library: "QGIS", config, snapshot });
	assert.equal(explicit.selected.library, "qgis");
	assert.equal(explicit.selected.skill, "qgis-process");
	assert.equal(explicit.status, "needs-confirmation");
	assert.ok(explicit.request.library !== null);
});

test("G3 keeps the designated usage verbatim and goes direct when clean", () => {
	const decision = decide({ task: "用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影", config, snapshot });
	assert.equal(decision.status, "direct");
	assert.equal(decision.canDirect, true);
	assert.equal(decision.selected.library, "gdal");
	assert.equal(decision.selected.skill, "gdal");
	assert.equal(decision.selected.usage, "gdalwarp -t_srs EPSG:3857");
	assert.equal(decision.request.usage, "gdalwarp -t_srs EPSG:3857");
	assert.ok(directNext(decision.selected).includes("gdalwarp -t_srs EPSG:3857"));
	assert.ok(directNext({ ...decision.selected, binaries: {} }).length > 0);
	assert.ok(confirmedNext(decision.selected, true).includes("已记住"));
	assert.ok(confirmedNext(decision.selected, false).includes("GDAL_DATA"));
	assert.ok(confirmedNext({ ...decision.selected, binaries: {}, env: {}, mode: "python", python: { interpreter: "py" } }, false).includes("py"));
	assert.ok(confirmedNext({ ...decision.selected, binaries: {}, env: {}, mode: "node" }, false).length > 0);
	const explicit = decide({ task: "转换", library: "gdal", usage: "ogr2ogr -f GPKG out.gpkg in.shp", config, snapshot });
	assert.equal(explicit.status, "direct");
	assert.equal(explicit.selected.usage, "ogr2ogr -f GPKG out.gpkg in.shp");
});

test("G3 risky usage asks for confirmation instead of going direct", () => {
	const risky = decide({ task: "用 gdalwarp -overwrite -t_srs EPSG:3857 覆盖 in.tif", config, snapshot });
	assert.equal(risky.status, "needs-confirmation");
	assert.equal(risky.canDirect, false);
	assert.ok(risky.risks.length > 0);
	const rm = decide({ task: "用 gdalwarp 覆盖", library: "gdal", usage: "rm -rf out.tif && gdalwarp in.tif out.tif", config, snapshot });
	assert.equal(rm.status, "needs-confirmation");
	assert.ok(rm.risks.length > 0);
	const drop = decide({ task: "清理", library: "gdal", usage: "psql -c 'DROP TABLE roads'", config, snapshot });
	assert.equal(drop.status, "needs-confirmation");
	assert.ok(drop.risks.some((risk) => risk.includes("破坏性")));
});

test("G4 reports missing items with checked locations and never switches silently", () => {
	const decision = decide({ task: "用 QGIS 做缓冲区", config, snapshot });
	assert.equal(decision.status, "needs-confirmation");
	assert.equal(decision.selected.library, "qgis");
	assert.equal(decision.selected.skill, "qgis-process");
	assert.equal(decision.missing.length, 1);
	assert.equal(decision.missing[0].library, "qgis");
	assert.deepEqual(decision.missing[0].checked, ["PATH", "python-import"]);
	assert.ok(decision.missing[0].installHint.length > 0);
	assert.ok(decision.blockers.some((blocker) => blocker.includes("QGIS") && blocker.includes("PATH")));
	assert.ok(decision.alternatives.every((alt) => alt.library !== "qgis"));
});

test("a version below the recipe minimum is a blocker", () => {
	const old = { ...snapshot, tools: { ...snapshot.tools, gdal: { ...snapshot.tools.gdal, binaries: { gdalinfo: { path: "C:/x/gdalinfo.exe", version: "2.4.0" } } } } };
	const decision = decide({ task: "转换格式", library: "gdal", config, snapshot: old });
	assert.equal(decision.status, "needs-confirmation");
	assert.ok(decision.blockers.some((blocker) => blocker.includes("2.4.0") && blocker.includes("3.0")));
	const direct = decide({ task: "用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影", config, snapshot: old });
	assert.equal(direct.status, "needs-confirmation");
	assert.ok(direct.blockers.length > 0);
});

test("a usage binary outside the locked library is a blocker", () => {
	const decision = decide({ task: "重投影", library: "qgis", usage: "gdalwarp -t_srs EPSG:3857 in.tif out.tif", config, snapshot });
	assert.equal(decision.status, "needs-confirmation");
	assert.ok(decision.blockers.some((blocker) => blocker.includes("gdalwarp") && blocker.includes("不属于")));
	const unknownBinary = decide({ task: "转换", library: "gdal", usage: "ogr2ogr -f GPKG out.gpkg in.shp", config, snapshot });
	assert.equal(unknownBinary.status, "direct");
});

test("missing task or unknown/ambiguous library asks for input", () => {
	const empty = decide({ task: "", config, snapshot });
	assert.equal(empty.status, DECISION_STATUS.INPUT);
	assert.equal(empty.selected, null);
	assert.match(empty.blockers[0], /缺少任务描述/u);
	const unknown = decide({ task: "转换", library: "not-a-lib", config, snapshot });
	assert.equal(unknown.status, DECISION_STATUS.INPUT);
	assert.equal(unknown.missing[0].library, "not-a-lib");
	assert.ok(unknown.missing[0].available.includes("gdal"));
	assert.match(unknown.blockers[0], /未知的库/u);
	const ambiguous = decide({ task: "GDAL 或 QGIS 哪个更合适", config, snapshot });
	assert.equal(ambiguous.status, DECISION_STATUS.INPUT);
	assert.equal(ambiguous.selected, null);
	assert.ok(ambiguous.blockers[0].includes("多个库"));
	assert.ok(ambiguous.blockers[0].includes("GDAL/OGR") && ambiguous.blockers[0].includes("QGIS"));
	assert.ok(ambiguous.blockers.every((blocker) => !blocker.includes("确认卡片")));
	assert.equal(ambiguous.next.includes("确认卡片"), false, "needs-input has no confirmation card; the next step must not promise one");
	assert.match(ambiguous.next, /library 参数/u);
	assert.deepEqual(ambiguous.request.mentioned, ["gdal", "qgis"]);
	assert.deepEqual(ambiguous.alternatives.map((alt) => alt.library), ["gdal", "qgis"]);
	assert.ok(ambiguous.alternatives.every((alt) => typeof alt.skill === "string" && typeof alt.tradeoff === "string"));
	const noMatch = decide({ task: "今天天气不错", config, snapshot, visibleSkills: [] });
	assert.equal(noMatch.status, DECISION_STATUS.INPUT);
	assert.ok(noMatch.blockers[0].includes("没有匹配到可用的技能配方"));
	// A designated library whose skills were trimmed out by the configured
	// catalog never falls back to an invisible skill: the plan stops at
	// needs-input with an explicit trim blocker and visible alternatives.
	const onlyGdal = decide({ task: "用 QGIS 做缓冲区", config: normalizeConfig({ skills: ["gdal"] }), snapshot: { tools: { gdal: snapshot.tools.gdal } }, visibleSkills: ["gdal"] });
	assert.equal(onlyGdal.status, DECISION_STATUS.INPUT);
	assert.equal(onlyGdal.selected, null);
	assert.equal(onlyGdal.request.library, "qgis");
	assert.ok(onlyGdal.blockers[0].includes("裁剪"));
	assert.ok(onlyGdal.blockers[0].includes("qgis-process"));
	assert.deepEqual(onlyGdal.alternatives.map((alt) => alt.library), ["gdal"]);
	const croppedOut = decide({ task: "用 QGIS 做缓冲区", config: normalizeConfig({ skills: ["gdal"] }), snapshot: { tools: { gdal: snapshot.tools.gdal } }, visibleSkills: ["shapely", "geopandas"] });
	assert.equal(croppedOut.status, DECISION_STATUS.INPUT);
	assert.equal(croppedOut.selected, null);
	assert.ok(croppedOut.blockers[0].includes("裁剪"));
	assert.ok(croppedOut.alternatives.every((alt) => alt.library !== "qgis"));
	// The explicit usage binary belongs to a trimmed skill: still no invisible
	// skill is selected, even when another skill of the same library is visible.
	const trimmedUsage = decide({ task: "用 GDAL 执行 ogrinfo -so in.gpkg layer", config, snapshot, visibleSkills: ["gdal-api"] });
	assert.equal(trimmedUsage.status, DECISION_STATUS.INPUT);
	assert.equal(trimmedUsage.selected, null);
	assert.ok(trimmedUsage.blockers.some((blocker) => blocker.includes("裁剪") && blocker.includes("gdal")));
	assert.ok(trimmedUsage.blockers.some((blocker) => blocker.includes("ogrinfo")));
	assert.ok(trimmedUsage.alternatives.every((alt) => alt.library !== "gdal"));
	// With the owning skill visible, the same request becomes a clean direct plan.
	const visibleUsage = decide({ task: "用 GDAL 执行 ogrinfo -so in.gpkg layer", config, snapshot, visibleSkills: ["gdal"] });
	assert.equal(visibleUsage.status, DECISION_STATUS.DIRECT);
	assert.equal(visibleUsage.selected.skill, "gdal");
	assert.equal(visibleUsage.selected.usage, "ogrinfo -so in.gpkg layer");
});

test("configuration precedence and user preference influence G1 scoring", () => {
	const preferQgis = normalizeConfig({ prefer: ["qgis"], tools: { qgis: { root: "C:/QGIS" } } });
	const qgisFound = { ...snapshot, tools: { ...snapshot.tools, qgis: { ...snapshot.tools.qgis, found: true, source: "config", binaries: { qgis_process: { path: "C:/QGIS/bin/qgis_process.exe", version: "3.44" } } } } };
	const decision = decide({ task: "做缓冲区", config: preferQgis, snapshot: qgisFound });
	assert.equal(decision.selected.library, "qgis");
	assert.ok(decision.selected.why.some((line) => line.includes("静态配置")));
	const g1Preferred = decide({ task: "做缓冲区", config: normalizeConfig({ prefer: ["qgis"] }), snapshot: qgisFound });
	assert.equal(g1Preferred.selected.library, "qgis");
	assert.ok(g1Preferred.selected.why.some((line) => line.includes("配置") || line.includes("路径")));
	const configuredButMissing = decide({ task: "用 GDAL 转换", config: normalizeConfig({ tools: { gdal: { root: "Z:/missing" } } }), snapshot: { tools: { gdal: { found: false, source: "missing", binaries: {}, checked: ["config", "Z:/missing/bin"] } } } });
	assert.ok(configuredButMissing.blockers[0].includes("静态配置") && configuredButMissing.blockers[0].includes("不存在"));
	const pathFound = { ...snapshot, tools: { ...snapshot.tools, gdal: { ...snapshot.tools.gdal, source: "path" } } };
	const fallback = decide({ task: "转换", library: "gdal", config: normalizeConfig({ tools: { gdal: { root: "Z:/missing" } } }), snapshot: pathFound });
	assert.ok(fallback.blockers.some((blocker) => blocker.includes("实际回退到")));
});

test("configured runtimes lift every covered library, report runtime hints and alternate QGIS lines", () => {
	// A runtimes.python path scores every Python library (shapely here) the same as a tools override.
	const withRuntime = normalizeConfig({ runtimes: { python: "C:/Python/python.exe" } });
	const shapelyFound = { tools: { shapely: { found: true, source: "python-import", binaries: {}, python: { interpreter: "C:/Python/python.exe", module: "shapely", version: "2.2.0" }, env: {}, checked: ["python-import"] } } };
	const configured = decide({ task: "计算缓冲区", library: "shapely", config: withRuntime, snapshot: shapelyFound });
	assert.equal(configured.selected.library, "shapely");
	assert.equal(configured.selected.runtime, "python");
	assert.equal(configured.missing.length, 0);
	// A configured OSGeo4W path is reported as the runtime source in why and uses the runtime label in missing blockers.
	const osgeo = normalizeConfig({ runtimes: { osgeo4w: "C:/OSGeo4W" } });
	const gdalFromRuntime = decide({ task: "用 GDAL 转换", config: osgeo, snapshot: { tools: { gdal: { found: true, source: "config", binaries: { ogr2ogr: { path: "C:/OSGeo4W/bin/ogr2ogr.exe", version: "3.13.4" } }, env: {}, checked: ["runtime:osgeo4w"] } } } });
	assert.ok(gdalFromRuntime.selected.why.some((line) => line.includes("OSGeo4W") && line.includes("7 个库")));
	assert.equal(gdalFromRuntime.selected.runtime, "osgeo4w");
	const gdalMissing = decide({ task: "用 GDAL 转换", config: osgeo, snapshot: { tools: { gdal: { found: false, source: "missing", binaries: {}, checked: ["config", "C:/OSGeo4W"] } } } });
	assert.ok(gdalMissing.blockers[0].includes("osgeo4w"));
	assert.ok(gdalMissing.blockers[0].includes("runtimes.gdal") === false && gdalMissing.blockers[0].includes("runtimes.osgeo4w"), gdalMissing.blockers[0]);
	assert.equal(gdalMissing.missing[0].runtime, "osgeo4w");
	assert.equal(gdalMissing.missing[0].runtimeEntry, "runtimes.osgeo4w");
	assert.equal(gdalMissing.missing[0].runtimeLabel, "OSGeo4W 安装根目录");
	assert.deepEqual(gdalMissing.missing[0].runtimeAlternates, ["runtimes.osgeo4w"]);
	// QGIS: either configured line covers the qgis library; the missing hint names both.
	const ltr = normalizeConfig({ runtimes: { "qgis-ltr": "C:/QGIS-LTR" } });
	const qgisMissing = decide({ task: "用 QGIS 做缓冲区", library: "qgis", config: ltr, snapshot: { tools: { qgis: { found: false, source: "missing", runtime: "qgis", binaries: {}, checked: ["config"] } } } });
	assert.equal(qgisMissing.missing[0].runtime, "qgis");
	assert.deepEqual(qgisMissing.missing[0].runtimeAlternates, ["runtimes.qgis", "runtimes.qgis-ltr"]);
	assert.ok(qgisMissing.blockers[0].includes("runtimes.qgis 或 runtimes.qgis-ltr"), qgisMissing.blockers[0]);
	assert.ok(qgisMissing.blockers[0].includes("静态配置") && qgisMissing.blockers[0].includes("（qgis）"));
	// Found via the LTS line: selected.runtime reflects the probing record (qgis-ltr), why mentions the runtime label.
	const qgisFound = { tools: { qgis: { found: true, source: "config", runtime: "qgis-ltr", binaries: { qgis_process: { path: "C:/QGIS-LTR/apps/qgis-ltr/bin/qgis_process.exe", version: "3.44.17" } }, env: {}, checked: ["runtime:qgis-ltr"] } } };
	const qgisOk = decide({ task: "做缓冲区", config: ltr, snapshot: qgisFound });
	assert.equal(qgisOk.selected.library, "qgis");
	assert.equal(qgisOk.selected.runtime, "qgis-ltr");
	assert.ok(qgisOk.selected.why.some((line) => line.includes("QGIS LTS") && line.includes("1 个库")));
	// A runtime-only env entry does not count as a path in scoring, and an unconfigured runtime falls back to generic missing blockers.
	const envOnly = normalizeConfig({ runtimes: { python: { env: { PYTHONPATH: "C:/x" } } } });
	const envMissing = decide({ task: "用 shapely 计算缓冲区", config: envOnly, snapshot: { tools: {} } });
	assert.ok(envMissing.blockers[0].includes("runtimes.python"));
	// tools override still wins for the why line.
	const both = normalizeConfig({ runtimes: { osgeo4w: "C:/OSGeo4W" }, tools: { gdal: { root: "C:/OSGeo4W" } } });
	const bothWhy = decide({ task: "用 GDAL 转换", config: both, snapshot: { tools: { gdal: { found: true, source: "config", binaries: {}, env: {}, checked: ["config"] } } } }).selected.why;
	assert.ok(bothWhy.some((line) => line.includes("静态配置")));
	assert.ok(bothWhy.some((line) => line.includes("OSGeo4W")));
});

test("planUsage picks python/node/service/meta modes and explicit usage mode detection", () => {
	const py = decide({ task: "计算缓冲区", config, snapshot });
	assert.equal(py.selected.library, "shapely");
	assert.equal(py.selected.mode, "python");
	assert.ok(py.selected.usage.includes("python -c"));
	assert.ok(py.selected.python !== undefined);
	assert.equal(py.selected.python.module, "shapely");
	const pyDecision = decide({ task: "用 shapely 计算缓冲区", library: "shapely", config, snapshot });
	assert.equal(pyDecision.selected.mode, "python");
	assert.ok(pyDecision.selected.usage.includes("buffer"));
	const explicitPy = planUsage({ pythonModules: ["x"], binaries: [], kind: "python", usage: {}, defaultUsage: "d" }, [], snapshot.tools.geopandas, "python wrangle.py");
	assert.equal(explicitPy.mode, "python");
	const node = planUsage({ pythonModules: [], nodeModules: ["leaflet"], binaries: [], kind: "node", usage: {}, defaultUsage: "npm run dev" }, [], { source: "node-dep" }, null);
	assert.equal(node.mode, "node");
	assert.equal(planUsage({ pythonModules: [], nodeModules: [], binaries: ["x"], kind: "cli", usage: {}, defaultUsage: "x --version" }, [], {}, "x run").mode, "cli");
	assert.equal(planUsage({ pythonModules: [], nodeModules: [], binaries: [], kind: "service", usage: {}, defaultUsage: "docker compose up" }, [], {}, null).mode, "service");
	const nodeDecision = decide({ task: "做 Web 地图", config, snapshot: { tools: { "maplibre-gl-js": { found: true, source: "node-dep", binaries: {}, node: { module: "maplibre-gl", version: "6.17.0" }, checked: [] } } } });
	assert.equal(nodeDecision.selected.library, "maplibre-gl-js");
	assert.equal(nodeDecision.selected.mode, "node");
	assert.equal(nodeDecision.selected.node.module, "maplibre-gl");
	const meta = decide({ task: "全流程方案", library: "opengis-all", config, snapshot: { tools: { "opengis-all": { found: true, source: "skill", binaries: {}, checked: [] } } } });
	assert.equal(meta.selected.library, "opengis-all");
	assert.equal(meta.status, "needs-confirmation");
});

test("explicit usage parsing and designated library resolution", () => {
	assert.equal(parseUsageFromTask("用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影"), "gdalwarp -t_srs EPSG:3857");
	assert.equal(parseUsageFromTask("用 `ogr2ogr -f GPKG out.gpkg in.shp` 转换"), "ogr2ogr -f GPKG out.gpkg in.shp");
	assert.equal(parseUsageFromTask("用 gdalinfo --version 看看"), null);
	assert.equal(parseUsageFromTask("用 ogrinfo -so in.gpkg layer 看看"), "ogrinfo -so in.gpkg layer");
	assert.equal(parseUsageFromTask("用 ogrinfo --version 看看"), null);
	assert.equal(parseUsageFromTask("用 gdalinfo --help 看看"), null);
	assert.equal(parseUsageFromTask("普通的任务"), null);
	assert.equal(parseUsageFromTask(""), null);
	assert.equal(parseUsageFromTask("用 \u0060gdalinfo --version\u0060 看看"), null);
	assert.equal(parseUsageFromTask("用 \u0060python -c import os\u0060 执行"), null);
	assert.equal(parseUsageFromTask("用 /usr/bin/gdalwarp -t_srs EPSG:3857 in.tif out.tif"), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(parseUsageFromTask("用 `/usr/bin/gdalwarp -t_srs EPSG:3857 in.tif out.tif`"), "/usr/bin/gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(resolveDesignatedLibrary("用 GDAL 转换", null).library, "gdal");
	assert.equal(resolveDesignatedLibrary("转换", "ogr2ogr").library, "gdal");
	assert.equal(resolveDesignatedLibrary("转换", "bogus").unknown, "bogus");
	assert.deepEqual(resolveDesignatedLibrary("转换", null), { library: null, source: "none", unknown: null, ambiguous: false, candidates: [] });
	assert.equal(resolveDesignatedLibrary("GDAL 或 QGIS 都行", null).ambiguous, true);
	assert.equal(resolveDesignatedLibrary("gd 和 gdal", null).library, "gdal");
	const ambiguousMention = decide({ task: "用 GDAL 或者用 QGIS 转换", config, snapshot });
	assert.equal(ambiguousMention.status, "needs-confirmation");
	assert.equal(ambiguousMention.selected.library, "gdal");
	assert.ok(ambiguousMention.blockers.some((blocker) => blocker.includes("多个库")));
	// A direct usage without any library designation is still not direct.
	const implicit = decide({ task: "用 shapely 计算缓冲区", config, snapshot });
	assert.equal(implicit.selected.library, "shapely");
	assert.equal(implicit.canDirect, false);
	// Wrapping quotes (ASCII double/single and Chinese curly) are stripped instead
	// of leaking into the usage string.
	assert.equal(parseUsageFromTask('用 "gdalwarp -t_srs EPSG:3857 in.tif out.tif" 重投影'), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(parseUsageFromTask("用 'gdalwarp -t_srs EPSG:3857 in.tif out.tif' 重投影"), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(parseUsageFromTask("用 “gdalwarp -t_srs EPSG:3857 in.tif out.tif” 重投影"), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(parseUsageFromTask("用 gdalwarp -t_srs EPSG:3857 in.tif out.tif” 重投影"), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	// Legitimately quoted arguments inside the command stay intact.
	assert.equal(parseUsageFromTask('用 gdalwarp -t_srs EPSG:3857 "in.tif" out.tif'), 'gdalwarp -t_srs EPSG:3857 "in.tif" out.tif');
	// Natural-language questions and explanations are not explicit usage.
	assert.equal(parseUsageFromTask("pdal translate 是什么意思？"), null);
	assert.equal(parseUsageFromTask("解释一下 gdalwarp -t_srs EPSG:3857 in.tif out.tif"), null);
	assert.equal(parseUsageFromTask("gdalwarp 怎么用"), null);
	assert.equal(parseUsageFromTask("pdal translate in.las out.laz 怎么用"), null);
	assert.equal(parseUsageFromTask("用 `gdalwarp -t_srs EPSG:3857` 怎么用？"), null);
	// Explicit imperatives still count, including library-qualified wording.
	assert.equal(parseUsageFromTask("用 GDAL 的 gdalwarp -t_srs EPSG:3857 in.tif out.tif"), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(parseUsageFromTask("使用 ogrinfo -so in.gpkg layer"), "ogrinfo -so in.gpkg layer");
	assert.equal(parseUsageFromTask("改成 gdalwarp -t_srs EPSG:3857 in.tif out.tif"), "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	// Negated usages are not explicit usage.
	assert.equal(parseUsageFromTask("不用 gdalwarp -t_srs EPSG:3857 in.tif out.tif"), null);
	assert.equal(parseUsageFromTask("不要运行 ogr2ogr -f GPKG out.gpkg in.shp"), null);
	// The README backtick example stays a direct plan with a clean usage string.
	const readme = decide({ task: "用 `gdalwarp -t_srs EPSG:3857` 重投影", config, snapshot });
	assert.equal(readme.status, DECISION_STATUS.DIRECT);
	assert.equal(readme.selected.library, "gdal");
	assert.equal(readme.selected.usage, "gdalwarp -t_srs EPSG:3857");
	const quoted = decide({ task: '用 "gdalwarp -t_srs EPSG:3857 in.tif out.tif" 重投影', config, snapshot });
	assert.equal(quoted.status, DECISION_STATUS.DIRECT);
	assert.equal(quoted.selected.usage, "gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	const question = decide({ task: "pdal translate 是什么意思？", config, snapshot });
	assert.equal(question.status, DECISION_STATUS.CONFIRM);
	assert.equal(question.request.usage, null);
	const multi = resolveDesignatedLibrary("GDAL 或 QGIS 哪个更合适", null);
	assert.deepEqual(multi, { library: null, source: "task", unknown: null, ambiguous: true, candidates: ["gdal", "qgis"] });
	// Backtick quotes around a binary designate its library.
	assert.deepEqual(resolveDesignatedLibrary("用 `gdalwarp -t_srs EPSG:3857` 重投影", null), { library: "gdal", source: "task", unknown: null, ambiguous: false, candidates: ["gdal"] });
	assert.deepEqual(resolveDesignatedLibrary("用 `GDAL` 转换", null), { library: "gdal", source: "task", unknown: null, ambiguous: false, candidates: ["gdal"] });
	// Quoted-only mentions fall back to all mentions instead of returning empty candidates.
	assert.deepEqual(resolveDesignatedLibrary("“GDAL” 转换", null), { library: "gdal", source: "task", unknown: null, ambiguous: false, candidates: ["gdal"] });
	// Negated mentions never designate; empty candidate sets are never ambiguous.
	assert.deepEqual(resolveDesignatedLibrary("不用 QGIS", null), { library: null, source: "none", unknown: null, ambiguous: false, candidates: [] });
	assert.deepEqual(resolveDesignatedLibrary("别用 QGIS，用 GDAL 转换", null).candidates, ["gdal"]);
	assert.equal(resolveDesignatedLibrary("不要用 QGIS 做缓冲区", null).library, null);
	assert.equal(resolveDesignatedLibrary(undefined, null).source, "none");
	assert.equal(resolveDesignatedLibrary("用 0 gdal 转换", null).library, "gdal");
	assert.deepEqual(extractCapabilities("重投影"), ["reproject"]);
});

test("USAGE_BINARIES stays in sync with recipe binary ownership", () => {
	for (const binary of USAGE_BINARIES) {
		const owners = librariesOfBinary(binary);
		assert.equal(owners.length, 1, binary + " must belong to exactly one recipe library, got " + JSON.stringify(owners));
	}
	// Every GDAL CLI binary must be usable as an explicit usage token.
	for (const binary of RECIPES.gdal.binaries) assert.ok(USAGE_BINARIES.includes(binary), binary + " must be listed in USAGE_BINARIES");
	assert.ok(USAGE_BINARIES.includes("ogrinfo"));
	assert.equal(parseUsageFromTask("用 ogrinfo -so in.gpkg layer"), "ogrinfo -so in.gpkg layer");
});

test("G1 scoring follows task capability order instead of recipe tag order", () => {
	// "vector-convert" comes first, "topology" second. GEOS lists geometry-ops
	// before topology, so the old matched[0] check never rewarded its topology
	// match while GDAL primary match was rewarded; with task-order weighting the
	// secondary capability is no longer mis-ranked.
	const scoringSnapshot = {
		checkedAt: "t",
		tools: {
			gdal: { found: true, source: "path", binaries: { gdalinfo: { path: "C:/bin/gdalinfo.exe", version: "3.13.4" } }, env: {}, checked: ["PATH"] },
			geos: { found: true, source: "path", binaries: { "geos-config": { path: "C:/bin/geos-config.exe", version: "3.13.0" } }, env: {}, checked: ["PATH"] }
		}
	};
	const decision = decide({ task: "转成 GeoPackage 拓扑异常", config, snapshot: scoringSnapshot });
	assert.deepEqual(decision.request.capabilities, ["vector-convert", "topology"]);
	assert.equal(decision.selected.library, "geos");
	assert.equal(decision.selected.skill, "geos");
	assert.ok(decision.alternatives.some((alt) => alt.library === "gdal"));
});

test("pythonUsage mode and trimmed ambiguous candidates", () => {
	// A found Python binding uses the recipe pythonUsage in python mode.
	const pyPlan = planUsage({ pythonModules: ["x"], binaries: [], kind: "python", usage: {}, defaultUsage: "d", pythonUsage: "python -c \"import x\"" }, [], { source: "python-import" }, null);
	assert.equal(pyPlan.mode, "python");
	assert.equal(pyPlan.usage, 'python -c "import x"');
	// An ambiguous task whose candidate library is trimmed reports it as a trimmed alternative.
	const trimmed = decide({ task: "GDAL 或 QGIS 哪个更合适", config, snapshot, visibleSkills: ["gdal"] });
	assert.equal(trimmed.status, DECISION_STATUS.INPUT);
	const qgis = trimmed.alternatives.find((alt) => alt.library === "qgis");
	assert.ok(qgis !== undefined);
	assert.equal(qgis.source, "trimmed");
	assert.equal(qgis.found, false);
	assert.ok(qgis.tradeoff.includes("裁剪"));
	assert.equal(qgis.skill, "qgis-process");
});

test("a direct plan with explicit library/usage uses the usage binary's skill", () => {
	const decision = decide({ task: "转换", library: "gdal", usage: "ogr2ogr -f GPKG out.gpkg in.shp", config, snapshot });
	assert.equal(decision.selected.skill, "gdal");
	assert.equal(decision.status, "direct");
	const api = decide({ task: "写脚本", library: "gdal", usage: "python -c 'from osgeo import gdal'", config, snapshot: { tools: { gdal: { ...snapshot.tools.gdal, source: "path", binaries: {} } } } });
	assert.equal(api.selected.library, "gdal");
	assert.equal(api.status, "needs-confirmation");
});
