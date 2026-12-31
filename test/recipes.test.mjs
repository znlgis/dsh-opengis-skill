import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	CAPABILITIES,
	CAPABILITY_IDS,
	CAPABILITY_LABELS,
	LIBRARIES,
	RECIPES,
	allRecipes,
	belowMinVersion,
	containsTerm,
	extractCapabilities,
	isRecipeBinary,
	librariesOfBinary,
	libraryIds,
	matchLibraries,
	recipeBinaries,
	recipeOf,
	recipeProblems,
	recipesOfLibrary,
	resolveLibraryName
} from "../lib/recipes.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetNames = readdirSync(join(root, "assets")).filter((name) => statSync(join(root, "assets", name, "SKILL.md"), { throwIfNoEntry: false })?.isFile() === true).sort();

test("every bundled skill has a recipe and the recipe table has no problems", () => {
	assert.equal(assetNames.length, 45);
	assert.deepEqual(recipeProblems(assetNames), []);
	assert.equal(allRecipes().length, 45);
	for (const name of assetNames) {
		const recipe = recipeOf(name);
		assert.ok(recipe !== undefined, name + " must have a recipe");
		assert.equal(recipe.skill, name);
		assert.ok(Object.hasOwn(LIBRARIES, recipe.library), name + " library must be known");
		assert.ok(recipe.capabilities.length > 0, name + " must carry a capability");
		assert.ok(recipe.defaultUsage.length > 0, name + " must carry a default usage");
		assert.equal(Object.isFrozen(recipe), true);
	}
	assert.equal(recipeOf("not-a-skill"), undefined);
	assert.equal(recipeOf("__proto__"), undefined);
});

test("library aliases are unique and resolve to one canonical id", () => {
	const seen = new Map();
	for (const [id, def] of Object.entries(LIBRARIES)) {
		assert.ok(def.aliases.length > 0, id + " needs aliases");
		assert.ok(def.skills.length > 0, id + " needs skills");
		for (const alias of def.aliases) {
			const key = alias.toLowerCase();
			assert.equal(seen.has(key) && seen.get(key) !== id, false, 'alias "' + alias + '" is shared by ' + seen.get(key) + " and " + id);
			seen.set(key, id);
		}
	}
	assert.equal(resolveLibraryName("GDAL"), "gdal");
	assert.equal(resolveLibraryName("ogr2ogr"), "gdal");
	assert.equal(resolveLibraryName("ogrinfo"), "gdal");
	assert.equal(resolveLibraryName("qgis_process"), "qgis");
	assert.equal(resolveLibraryName("GeoServer REST"), "geoserver");
	assert.equal(resolveLibraryName("maplibre native"), "maplibre-native");
	assert.equal(resolveLibraryName("gdal-api"), "gdal");
	assert.equal(resolveLibraryName("whitebox-tools"), "whitebox");
	assert.equal(resolveLibraryName("  "), undefined);
	assert.equal(resolveLibraryName("nope"), undefined);
	assert.equal(resolveLibraryName(null), undefined);
	assert.deepEqual(libraryIds(), Object.keys(LIBRARIES));
	assert.deepEqual(recipesOfLibrary("gdal").map((recipe) => recipe.skill), ["gdal", "gdal-api"]);
	assert.deepEqual(recipesOfLibrary("nope"), []);
});

test("binary ownership is derived from recipes", () => {
	assert.deepEqual(librariesOfBinary("ogr2ogr"), ["gdal"]);
	assert.deepEqual(librariesOfBinary("ogrinfo"), ["gdal"]);
	assert.deepEqual(librariesOfBinary("qgis_process"), ["qgis"]);
	assert.deepEqual(librariesOfBinary("not-a-binary"), []);
	assert.equal(isRecipeBinary("gdalwarp"), true);
	assert.equal(isRecipeBinary("ogrinfo"), true);
	assert.equal(isRecipeBinary("ls"), false);
	assert.ok(recipeBinaries().includes("gdalinfo"));
	assert.ok(recipeBinaries().includes("ogrinfo"));
	assert.ok(recipeBinaries().includes("qgis_process"));
});

test("capability labels map every controlled capability to a non-empty Chinese label", () => {
	assert.deepEqual(Object.keys(CAPABILITY_LABELS), [...CAPABILITY_IDS]);
	assert.equal(CAPABILITY_IDS.length >= 20, true);
	for (const id of CAPABILITY_IDS) {
		assert.equal(typeof CAPABILITY_LABELS[id], "string");
		assert.equal(CAPABILITY_LABELS[id].length >= 2, true, id + " needs a human-readable label");
		assert.equal(CAPABILITY_LABELS[id], CAPABILITY_LABELS[id].trim());
	}
	// Spot-check the full label table so an emptied or replaced label is caught.
	assert.deepEqual({ ...CAPABILITY_LABELS }, {
		"vector-convert": "矢量格式转换",
		reproject: "重投影/坐标转换",
		mosaic: "影像镶嵌",
		clip: "裁剪裁切",
		"raster-calc": "栅格计算",
		cog: "云优化 GeoTIFF",
		"raster-metadata": "栅格元数据/信息",
		"vector-analysis": "矢量查询与分析",
		"spatial-join": "空间连接",
		overlay: "叠加/求交",
		buffer: "缓冲区",
		"geometry-ops": "几何运算",
		topology: "拓扑与有效性",
		"spatial-db": "空间数据库",
		"spatial-sql": "空间 SQL",
		"point-cloud": "点云处理",
		terrain: "地形水文",
		"map-render": "地图渲染出图",
		"web-map": "Web 地图",
		"3d-visualization": "三维可视化",
		tile: "瓦片与切片",
		"service-publish": "服务与图层发布",
		"rest-publish": "REST 自动化发布",
		metadata: "元数据与编目",
		photogrammetry: "无人机摄影测量",
		coordinate: "坐标参考系操作",
		"python-api": "Python 绑定/脚本",
		desktop: "QGIS 桌面/批处理",
		"windows-map": "桌面端地图控件",
		"java-lib": "Java 生态库",
		"dotnet-lib": ".NET 生态库",
		"web-map-lib": "Web 地图组件库",
		"mobile-map": "移动端/原生地图",
		pipeline: "流程编排",
		overview: "全流程索引"
	});
});

test("every controlled capability has non-empty request phrases and labels stay unique", () => {
	const seen = new Set();
	for (const id of CAPABILITY_IDS) {
		const phrases = CAPABILITIES[id];
		assert.equal(Array.isArray(phrases) && phrases.length >= 2, true, id + " needs request phrases");
		for (const phrase of phrases) {
			assert.equal(typeof phrase === "string" && phrase.trim().length > 0, true, id + " has an empty phrase");
			assert.equal(seen.has(phrase), false, "phrase \"" + phrase + "\" is shared between capabilities");
			seen.add(phrase);
		}
	}
});

test("capability extraction follows request wording and word boundaries", () => {
	assert.deepEqual(extractCapabilities("把这个 Shapefile 转成 GeoPackage"), ["vector-convert"]);
	assert.deepEqual(extractCapabilities("用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影"), ["reproject", "coordinate"]);
	assert.deepEqual(extractCapabilities("用 GDAL 把这个转 GeoPackage"), ["vector-convert"]);
	assert.deepEqual(extractCapabilities("做一个网页地图展示轨迹"), ["web-map"]);
	assert.deepEqual(extractCapabilities(""), []);
	assert.deepEqual(extractCapabilities("今天天气不错"), []);
	for (const capability of extractCapabilities("镶嵌影像并计算 NDVI 再切片发布 WMS 服务")) {
		assert.ok(CAPABILITY_IDS.includes(capability), capability + " must be a controlled capability id");
	}
	assert.ok(CAPABILITY_IDS.length >= 20);
	assert.deepEqual(CAPABILITY_IDS, Object.keys(CAPABILITY_LABELS));
	for (const phrases of Object.values(CAPABILITIES)) assert.equal(Object.isFrozen(phrases), true);
});

test("library mentions respect ASCII word boundaries and prefer the longest alias", () => {
	assert.deepEqual(matchLibraries("用 GDAL 处理").map((m) => m.library), ["gdal"]);
	assert.deepEqual(matchLibraries("geoserver 的 geos 问题").map((m) => m.library), ["geoserver", "geos"]);
	assert.deepEqual(matchLibraries("geoserver cloud 部署").map((m) => m.library), ["geoserver-cloud"]);
	assert.deepEqual(matchLibraries("用 maplibre native 做离线地图").map((m) => m.library), ["maplibre-native"]);
	assert.deepEqual(matchLibraries("用 maplibre-gl 做网页地图").map((m) => m.library), ["maplibre-gl-js"]);
	assert.deepEqual(matchLibraries("gisdata 这类单词不该命中任何库"), []);
	assert.deepEqual(matchLibraries("不用 geoserver，用 gdal").map((m) => m.library), ["geoserver", "gdal"]);
	const matches = matchLibraries("用 GDAL 处理，顺便提一下 QGIS");
	assert.equal(matches[0].imperative, true);
	assert.equal(matches[1].imperative, false);
	const via = matchLibraries("通过 QGIS 做缓冲区");
	assert.equal(via[0].imperative, true);
	assert.deepEqual(matchLibraries(""), []);
});

test("backtick designations are imperative while stray backslash/x/6/0 characters are not", () => {
	const backtick = String.fromCharCode(96);
	assert.equal(matchLibraries("用 " + backtick + "gdalwarp -t_srs EPSG:3857" + backtick + " 重投影")[0].imperative, true);
	assert.equal(matchLibraries("用 " + backtick + "GDAL" + backtick + " 转换")[0].imperative, true);
	assert.equal(matchLibraries("用 " + backtick + "qgis_process list --json" + backtick + " 看看")[0].imperative, true);
	// The old character class [\x60"'] matched the literal characters \ x 6 0
	// instead of a backtick; a bare digit/letter after 用 must not designate.
	assert.equal(matchLibraries("用 0 gdal 转换")[0].imperative, false);
	assert.equal(matchLibraries("用 6 qgis 转换")[0].imperative, false);
	assert.equal(matchLibraries("用 x gdal 转换")[0].imperative, false);
	assert.equal(matchLibraries("用 \\x60 gdal 转换")[0].imperative, false);
});

test("negated library mentions are flagged and never imperative", () => {
	const negated = matchLibraries("不用 geoserver，用 gdal");
	assert.deepEqual(negated.map((match) => [match.library, match.imperative, match.negated]), [
		["geoserver", false, true],
		["gdal", true, false]
	]);
	assert.deepEqual(matchLibraries("别用 QGIS 做缓冲区").map((match) => [match.library, match.imperative, match.negated]), [["qgis", false, true]]);
	assert.deepEqual(matchLibraries("不要用 QGIS").map((match) => match.negated), [true]);
	assert.deepEqual(matchLibraries("为什么不用 QGIS？").map((match) => match.negated), [true]);
	// A-not-A questions ("能不能用/可不可以") are requests, not negations.
	assert.deepEqual(matchLibraries("能不能用 QGIS 做？").map((match) => [match.library, match.imperative, match.negated]), [["qgis", true, false]]);
	// A negated first mention followed by a positive one still designates the latter.
	assert.equal(matchLibraries("不用 QGIS，改用 GDAL").find((match) => match.library === "gdal").imperative, true);
});

test("containsTerm applies boundaries only to Latin terms", () => {
	assert.equal(containsTerm("geoserver", "geos"), false);
	assert.equal(containsTerm("geos 的拓扑", "geos"), true);
	assert.equal(containsTerm("把 shapefile 转成 gpkg", "格式转换"), false);
	assert.equal(containsTerm("执行格式转换", "格式转换"), true);
	assert.equal(containsTerm(undefined, "gdal"), false);
});

test("belowMinVersion compares numeric version parts", () => {
	assert.equal(belowMinVersion("2.10.0", "3.0"), true);
	assert.equal(belowMinVersion("3.13.4", "3.0"), false);
	assert.equal(belowMinVersion("3.0", "3.0"), false);
	assert.equal(belowMinVersion("3.0.0", "3.0.1"), true);
	assert.equal(belowMinVersion("3.0.1", "3.0"), false);
	assert.equal(belowMinVersion("9.9", "10"), true);
	assert.equal(belowMinVersion("", "3.0"), false);
	assert.equal(belowMinVersion("abc", "3.0"), false);
	assert.equal(belowMinVersion("3.0", "abc"), false);
	assert.equal(belowMinVersion(null, "3.0"), false);
	assert.equal(belowMinVersion("3.0", null), false);
	assert.equal(belowMinVersion("3.1", "3.0.0.1"), false);
});

test("recipeProblems reports every category of drift", () => {
	const names = assetNames;
	assert.ok(recipeProblems([...names, "ghost-skill"]).some((problem) => problem.includes('"ghost-skill" has no recipe')));
	assert.ok(recipeProblems(names.filter((name) => name !== "gdal")).some((problem) => problem.includes('RECIPES names "gdal"')));
	assert.ok(recipeProblems(names).length === 0);
	// Synthetic tables exercise every drift branch without touching the frozen exports.
	const baseRecipe = { skill: "alpha", library: "alpha-lib", kind: "cli", binaries: ["alpha-cli"], pythonModules: [], nodeModules: [], images: [], capabilities: ["vector-convert"], usage: { "vector-convert": "alpha-cli run" }, defaultUsage: "alpha-cli --version", taskKeywords: [], installHint: "" };
	const baseTables = () => ({ recipes: { alpha: { ...baseRecipe } }, libraries: { "alpha-lib": { id: "alpha-lib", label: "Alpha", aliases: ["alpha-lib"], skills: ["alpha"] } }, capabilities: { "vector-convert": "转换" } });
	assert.deepEqual(recipeProblems(["alpha"], baseTables()), []);
	const ghostLib = baseTables();
	ghostLib.recipes.alpha.library = "ghost-library";
	assert.ok(recipeProblems(["alpha"], ghostLib).some((p) => p.includes('names unknown library "ghost-library"')));
	const noCap = baseTables();
	noCap.recipes.alpha.capabilities = [];
	assert.ok(recipeProblems(["alpha"], noCap).some((p) => p.includes('"alpha" has no capability tag')));
	const badCap = baseTables();
	badCap.recipes.alpha.capabilities = ["not-a-capability"];
	badCap.recipes.alpha.usage = {};
	assert.ok(recipeProblems(["alpha"], badCap).some((p) => p.includes('names unknown capability "not-a-capability"')));
	const badUsage = baseTables();
	badUsage.recipes.alpha.capabilities = ["vector-convert"];
	badUsage.recipes.alpha.usage = { nope: "x" };
	assert.ok(recipeProblems(["alpha"], badUsage).some((p) => p.includes('has usage for undeclared capability "nope"')));
	const noUsage = baseTables();
	noUsage.recipes.alpha.defaultUsage = "";
	assert.ok(recipeProblems(["alpha"], noUsage).some((p) => p.includes('"alpha" has no default usage')));
	const noProbe = baseTables();
	noProbe.recipes.alpha.binaries = [];
	assert.ok(recipeProblems(["alpha"], noProbe).some((p) => p.includes('"alpha" declares no probe target')));
	const ghostRecipe = baseTables();
	ghostRecipe.recipes.ghost = { ...baseRecipe, skill: "ghost" };
	assert.ok(recipeProblems(["alpha"], ghostRecipe).some((p) => p.includes('RECIPES names "ghost"')));
	const notListed = baseTables();
	notListed.libraries["alpha-lib"].skills = [];
	assert.ok(recipeProblems(["alpha"], notListed).some((p) => p.includes('does not list skill "alpha"')));
	const badAlias = baseTables();
	badAlias.libraries["alpha-lib"].aliases = ["renamed"];
	assert.ok(recipeProblems(["alpha"], badAlias).some((p) => p.includes('does not own an alias matching its id')));
	const backRef = baseTables();
	backRef.libraries["alpha-lib"].skills = ["alpha", "ghost"];
	assert.ok(recipeProblems(["alpha"], backRef).some((p) => p.includes('lists a skill that does not point back to it')));
	const shared = baseTables();
	shared.recipes.beta = { ...baseRecipe, skill: "beta", library: "beta-lib" };
	shared.libraries["beta-lib"] = { id: "beta-lib", label: "Beta", aliases: ["beta-lib", "alpha-lib"], skills: ["beta"] };
	assert.ok(recipeProblems(["alpha", "beta"], shared).some((p) => p.includes('alias "alpha-lib" is shared by')));
	const unknownLibraryInRecipe = baseTables();
	unknownLibraryInRecipe.recipes.alpha.library = "ghost";
	assert.ok(recipeProblems(["alpha"], unknownLibraryInRecipe).some((p) => p.includes('names unknown library "ghost"')));
	assert.deepEqual(recipeProblems(names), []);
	assert.equal(RECIPES.gdal.library, "gdal");
	assert.equal(Object.isFrozen(RECIPES.gdal.usage), true);
	assert.equal(Object.isFrozen(RECIPES.gdal.binaries), true);
	assert.equal(Object.isFrozen(LIBRARIES.gdal.aliases), true);
	assert.equal(Object.isFrozen(LIBRARIES.gdal.skills), true);
});

test("matching helpers handle boundary inputs deterministically", () => {
	assert.deepEqual(allRecipes().map((recipe) => recipe.skill).sort(), [...assetNames].sort());
	assert.equal(libraryIds().length, Object.keys(LIBRARIES).length);
	assert.equal(recipesOfLibrary("nope").length, 0);
	assert.equal(recipeOf("nope"), undefined);
	assert.equal(resolveLibraryName("   "), undefined);
	assert.equal(resolveLibraryName("gdal-renamed"), undefined);
	assert.equal(containsTerm(undefined, "Gdal"), false);
	assert.equal(containsTerm("GDAL 转换", "Gdal"), true);
	assert.equal(extractCapabilities(undefined).length, 0);
	assert.deepEqual(matchLibraries(undefined), []);
	assert.deepEqual(librariesOfBinary("nope"), []);
	assert.equal(isRecipeBinary("nope"), false);
	// Two aliases at the same position resolve deterministically by library id.
	const overlap = matchLibraries("proj projnet");
	assert.deepEqual(overlap.map((m) => m.library), ["proj", "projnet4geoapi"]);
	// A non-alphanumeric prefix (punctuation) is a valid boundary.
	assert.deepEqual(matchLibraries("(gdal)").map((m) => m.library), ["gdal"]);
	// Version parsing edge cases.
	assert.equal(belowMinVersion("3", "3.0"), false);
	assert.equal(belowMinVersion("3.0.0", "3"), false);
	assert.equal(belowMinVersion("2.9", "3"), true);
	assert.equal(belowMinVersion("3.0.0-alpha", "3.0"), false);
	assert.equal(belowMinVersion(null, undefined), false);
});
