import assert from "node:assert/strict";
import test from "node:test";
import { LIBRARIES, libraryIds } from "../lib/recipes.js";
import {
	CATEGORIES,
	RUNTIME_ALTERNATES,
	RUNTIME_DEFS,
	RUNTIME_IDS,
	RUNTIME_KINDS,
	RUNTIME_LABELS,
	RUNTIME_LIBRARIES,
	RUNTIME_SHARED_LIBRARIES,
	categoryOfLibrary,
	categoryOfRuntime,
	isLanguageRuntime,
	librariesInCategory,
	librariesOfRuntime,
	resolveRuntimeName,
	runtimeIds,
	runtimeLabel,
	runtimeOfLibrary,
	runtimesOfLibrary
} from "../lib/runtimes.js";

test("runtime ids, kinds and labels are exact", () => {
	assert.deepEqual([...RUNTIME_IDS], ["python", "java", "dotnet", "docker", "node", "osgeo4w", "qgis", "qgis-ltr", "whitebox", "duckdb", "opengis-daf"]);
	assert.deepEqual({ ...RUNTIME_KINDS }, {
		python: "language",
		java: "language",
		dotnet: "language",
		docker: "container",
		node: "node",
		osgeo4w: "bundle",
		qgis: "bundle",
		"qgis-ltr": "bundle",
		whitebox: "standalone",
		duckdb: "standalone",
		"opengis-daf": "standalone"
	});
	assert.deepEqual({ ...RUNTIME_LABELS }, {
		python: "Python 解释器",
		java: "Java 运行时（JDK/JRE）",
		dotnet: ".NET 运行时/SDK",
		docker: "Docker CLI",
		node: "Node 依赖工作区",
		osgeo4w: "OSGeo4W 安装根目录",
		qgis: "QGIS（正式版）",
		"qgis-ltr": "QGIS LTS（长期支持版）",
		whitebox: "WhiteboxTools",
		duckdb: "DuckDB CLI",
		"opengis-daf": "OpenGisDAF（daf）"
	});
	assert.deepEqual(runtimeIds(), [...RUNTIME_IDS]);
	assert.equal(Object.hasOwn(RUNTIME_DEFS, "qgis-ltr"), true);
	assert.deepEqual([...RUNTIME_DEFS["qgis-ltr"].wrappers], ["qgis_process-qgis-ltr.bat"]);
	assert.deepEqual([...RUNTIME_DEFS.qgis.wrappers], ["qgis_process-qgis.bat", "qgis_process.bat"]);
	assert.deepEqual([...RUNTIME_DEFS["qgis-ltr"].rootDirs], ["bin", "apps/qgis-ltr/bin"]);
	assert.equal(RUNTIME_DEFS.node.exec, null);
	assert.equal(RUNTIME_DEFS.docker.kind, "container");
	for (const id of RUNTIME_IDS) {
		assert.equal(typeof RUNTIME_KINDS[id], "string");
		assert.equal(RUNTIME_LABELS[id].trim().length > 0, true);
		assert.deepEqual(runtimeLabel(id), RUNTIME_LABELS[id]);
		assert.equal(isLanguageRuntime(id), RUNTIME_KINDS[id] === "language");
	}
	assert.equal(runtimeLabel("unknown-runtime"), "unknown-runtime");
	assert.equal(isLanguageRuntime("unknown-runtime"), false);
});

test("aliases resolve to canonical runtime ids and unknown names return undefined", () => {
	assert.equal(resolveRuntimeName("python"), "python");
	assert.equal(resolveRuntimeName(" PY "), "python");
	assert.equal(resolveRuntimeName("python3"), "python");
	assert.equal(resolveRuntimeName("jdk"), "java");
	assert.equal(resolveRuntimeName("JAVA_HOME"), "java");
	assert.equal(resolveRuntimeName("dotnet-sdk"), "dotnet");
	assert.equal(resolveRuntimeName("net"), "dotnet");
	assert.equal(resolveRuntimeName("nodejs"), "node");
	assert.equal(resolveRuntimeName("osgeo"), "osgeo4w");
	assert.equal(resolveRuntimeName("qgis-ltr"), "qgis-ltr");
	assert.equal(resolveRuntimeName("qgis-lts"), "qgis-ltr");
	assert.equal(resolveRuntimeName("QGIS LTR"), "qgis-ltr");
	assert.equal(resolveRuntimeName("qgis_process-qgis-ltr"), "qgis-ltr");
	assert.equal(resolveRuntimeName("qgis"), "qgis");
	assert.equal(resolveRuntimeName("qgis-release"), "qgis");
	assert.equal(resolveRuntimeName("qgis_process"), "qgis");
	assert.equal(resolveRuntimeName("whitebox-tools"), "whitebox");
	assert.equal(resolveRuntimeName("duckdb-spatial"), "duckdb");
	assert.equal(resolveRuntimeName("daf"), "opengis-daf");
	assert.equal(resolveRuntimeName("opengis_daf"), "opengis-daf");
	assert.equal(resolveRuntimeName("nope"), undefined);
	assert.equal(resolveRuntimeName(""), undefined);
	assert.equal(resolveRuntimeName(null), undefined);
	assert.equal(resolveRuntimeName(42), undefined);
});

test("every catalogue library is covered exactly once and QGIS has two lines", () => {
	const catalog = libraryIds();
	assert.equal(catalog.length, 41);
	assert.equal(Object.keys(RUNTIME_LIBRARIES).length, catalog.length - 1, "every library except the index skill has a runtime");
	for (const library of catalog) {
		if (library === "opengis-all") {
			assert.equal(runtimeOfLibrary(library), undefined);
			assert.deepEqual(runtimesOfLibrary(library), []);
			continue;
		}
		const runtime = runtimeOfLibrary(library);
		assert.equal(typeof runtime, "string", library + " must map to a runtime");
		assert.equal(Object.hasOwn(RUNTIME_DEFS, runtime), true, library + " maps to a known runtime");
		assert.equal(librariesOfRuntime(runtime).includes(library), true, library + " is covered by " + runtime);
	}
	assert.deepEqual(runtimesOfLibrary("qgis"), ["qgis", "qgis-ltr"]);
	assert.deepEqual(runtimesOfLibrary("gdal"), ["osgeo4w"]);
	assert.equal(runtimeOfLibrary("opengis-all"), undefined);
	assert.equal(runtimeOfLibrary("not-a-library"), undefined);
	assert.deepEqual(librariesOfRuntime("qgis"), ["qgis"]);
	assert.deepEqual(librariesOfRuntime("qgis-ltr"), ["qgis"]);
	assert.deepEqual(librariesOfRuntime("java"), ["geotools", "jts", "geometry-api-java", "opengis-utils-for-java"]);
	assert.deepEqual(librariesOfRuntime("dotnet"), ["projnet4geoapi", "nettopologysuite", "geometry-api-net", "opengis-utils-for-net", "mapsui", "sharpmap", "brutile"]);
	assert.deepEqual(librariesOfRuntime("python"), ["shapely", "geopandas", "geopipe-agent", "stac-cog-titiler", "geolibre"]);
	assert.deepEqual(librariesOfRuntime("node"), ["openlayers", "leaflet", "maplibre-gl-js", "maplibre-native", "mapbox-gl-js", "cesiumjs", "deck-gl", "kepler-gl"]);
	assert.equal(librariesOfRuntime("osgeo4w").includes("gdal"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("proj"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("grass"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("pdal"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("geos"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("spatialite"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("mapserver"), true);
	assert.equal(librariesOfRuntime("osgeo4w").includes("gdal-api"), false, "gdal-api is a skill of the gdal library, not its own library id");
	assert.deepEqual(librariesOfRuntime("docker"), ["postgis", "geoserver", "geoserver-cloud", "geonode", "opendronemap"]);
	assert.deepEqual(librariesOfRuntime("whitebox"), ["whitebox"]);
	assert.deepEqual(librariesOfRuntime("duckdb"), ["duckdb-spatial"]);
	assert.deepEqual(librariesOfRuntime("opengis-daf"), ["opengis-daf"]);
	// Every mapped library exists in the catalogue.
	for (const library of Object.keys(RUNTIME_LIBRARIES)) assert.equal(Object.hasOwn(LIBRARIES, library), true, library + " must be a catalogue library");
	// Every runtime covers at least one library and every RUNTIME_DEFS.libraries entry matches the mapping.
	let total = 0;
	for (const id of RUNTIME_IDS) {
		const covered = librariesOfRuntime(id);
		assert.ok(covered.length > 0, id + " must cover at least one library");
		total += covered.length;
		assert.deepEqual([...RUNTIME_DEFS[id].libraries], covered, id + " defs and mapping agree");
	}
	assert.equal(total, 41, "40 non-index libraries plus qgis counted for both QGIS lines");
	assert.equal(RUNTIME_SHARED_LIBRARIES["qgis-ltr"], "qgis");
	assert.deepEqual([...RUNTIME_ALTERNATES.qgis], ["qgis", "qgis-ltr"]);
});

test("categories cover every library and runtime exactly once", () => {
	assert.deepEqual(CATEGORIES.map((category) => category.id), ["index", "java", "dotnet", "python", "node", "bundle", "qgis", "standalone", "service"]);
	for (const category of CATEGORIES) {
		assert.equal(typeof category.label, "string");
		assert.ok(category.label.length > 0);
		assert.ok(category.description.length > 0);
	}
	assert.equal(categoryOfLibrary("opengis-all"), "index");
	assert.equal(categoryOfLibrary("gdal"), "bundle");
	assert.equal(categoryOfLibrary("qgis"), "qgis");
	assert.equal(categoryOfLibrary("geotools"), "java");
	assert.equal(categoryOfLibrary("shapely"), "python");
	assert.equal(categoryOfLibrary("leaflet"), "node");
	assert.equal(categoryOfLibrary("whitebox"), "standalone");
	assert.equal(categoryOfLibrary("duckdb-spatial"), "standalone");
	assert.equal(categoryOfLibrary("postgis"), "service");
	assert.equal(categoryOfLibrary("not-a-library"), "standalone");
	assert.equal(categoryOfRuntime("qgis-ltr"), "qgis");
	assert.equal(categoryOfRuntime("qgis"), "qgis");
	assert.equal(categoryOfRuntime("osgeo4w"), "bundle");
	assert.equal(categoryOfRuntime("python"), "python");
	assert.equal(categoryOfRuntime("docker"), "service");
	assert.equal(categoryOfRuntime("unknown"), "standalone");
	// Every library appears in exactly one category; every runtime too.
	const catalog = libraryIds();
	for (const library of catalog) {
		const matches = CATEGORIES.filter((category) => categoryOfLibrary(library) === category.id);
		assert.equal(matches.length, 1, library + " must belong to exactly one category");
	}
	for (const runtime of RUNTIME_IDS) {
		const matches = CATEGORIES.filter((category) => categoryOfRuntime(runtime) === category.id);
		assert.equal(matches.length, 1, runtime + " must belong to exactly one category");
	}
	const index = librariesInCategory("index", catalog);
	assert.deepEqual([...index], ["opengis-all"]);
	const qgisLibraries = librariesInCategory("qgis", catalog);
	assert.deepEqual([...qgisLibraries], ["qgis"]);
	const counts = {};
	for (const library of catalog) counts[categoryOfLibrary(library)] = (counts[categoryOfLibrary(library)] ?? 0) + 1;
	assert.deepEqual(counts, { index: 1, bundle: 7, qgis: 1, java: 4, python: 5, standalone: 3, service: 5, node: 8, dotnet: 7 });
	// Default library list argument uses the mapping keys.
	assert.equal(librariesInCategory("java").length, 4);
	const categorySkills = {};
	for (const library of catalog) {
		const category = categoryOfLibrary(library);
		categorySkills[category] = (categorySkills[category] ?? 0) + LIBRARIES[library].skills.length;
	}
	assert.equal(Object.values(categorySkills).reduce((sum, value) => sum + value, 0), 45, "categories partition the 45 skills");
	assert.equal(categorySkills["qgis"], 3);
	assert.equal(categorySkills["service"], 6);
});

test("45 skills are partitioned by runtime coverage", () => {
	const skillCount = Object.values(LIBRARIES).reduce((sum, library) => sum + library.skills.length, 0);
	assert.equal(skillCount, 45);
	const byRuntime = {};
	for (const [library, runtime] of Object.entries(RUNTIME_LIBRARIES)) {
		byRuntime[runtime] = (byRuntime[runtime] ?? 0) + LIBRARIES[library].skills.length;
	}
	assert.deepEqual(byRuntime, { java: 4, dotnet: 7, python: 5, node: 8, osgeo4w: 8, qgis: 3, whitebox: 1, duckdb: 1, "opengis-daf": 1, docker: 6 });
	const grouped = Object.values(byRuntime).reduce((sum, value) => sum + value, 0);
	assert.equal(grouped + LIBRARIES["opengis-all"].skills.length, 45, "one index skill plus 44 runtime-covered skills");
});

test("runtime aliases and definitions stay consistent", () => {
	// The qgis_pr alias was a typo; the wrapper basename is the intentional alias.
	assert.equal(resolveRuntimeName("qgis_pr"), undefined);
	assert.equal(resolveRuntimeName("qgis_process-qgis"), "qgis");
	assert.equal(resolveRuntimeName("qgis_process-qgis.bat"), undefined);
	assert.equal(resolveRuntimeName("qgis-process"), undefined);
	assert.equal(resolveRuntimeName("qgis-server"), "qgis");
	assert.equal(resolveRuntimeName("QGIS_process-QGIS"), "qgis");
	assert.equal(resolveRuntimeName("qgis-lts"), "qgis-ltr");
	assert.equal(resolveRuntimeName("qgis_process-qgis-ltr"), "qgis-ltr");
	// Every canonical id resolves to itself, and every table covers exactly the ids.
	for (const id of RUNTIME_IDS) {
		assert.equal(resolveRuntimeName(id), id, id + " must resolve to itself");
		assert.equal(Object.hasOwn(RUNTIME_DEFS, id), true, id + " must have a definition");
		assert.equal(Object.hasOwn(RUNTIME_KINDS, id), true, id + " must have a kind");
		assert.equal(Object.hasOwn(RUNTIME_LABELS, id), true, id + " must have a label");
		assert.equal(RUNTIME_DEFS[id].kind, RUNTIME_KINDS[id], id + " def kind and kind table agree");
		const def = RUNTIME_DEFS[id];
		assert.equal(Array.isArray(def.binaries), true, id + " binaries");
		assert.equal(Array.isArray(def.rootDirs), true, id + " rootDirs");
		assert.equal(Array.isArray(def.env), true, id + " env metadata");
		assert.equal(def.exec === null || typeof def.exec === "string", true, id + " exec metadata");
		assert.equal(Object.isFrozen(def), true, id + " definition is frozen");
	}
	assert.deepEqual(Object.keys(RUNTIME_KINDS).sort(), [...RUNTIME_IDS].sort());
	assert.deepEqual(Object.keys(RUNTIME_LABELS).sort(), [...RUNTIME_IDS].sort());
	assert.deepEqual(Object.keys(RUNTIME_DEFS).sort(), [...RUNTIME_IDS].sort());
	// QGIS wrapper names are line-specific first and generic last.
	assert.deepEqual([...RUNTIME_DEFS.qgis.wrappers], ["qgis_process-qgis.bat", "qgis_process.bat"]);
	assert.deepEqual([...RUNTIME_DEFS["qgis-ltr"].wrappers], ["qgis_process-qgis-ltr.bat"]);
	for (const id of ["qgis", "qgis-ltr"]) {
		assert.equal(RUNTIME_DEFS[id].binaries.includes("qgis_process"), true);
		assert.equal(RUNTIME_DEFS[id].binaries.includes("qgis_mapserv.fcgi"), true);
	}
	// Common aliases used in configuration all normalise to a known runtime.
	const aliasPairs = [
		["py", "python"],
		["python.exe", "python"],
		["jdk", "java"],
		["jre", "java"],
		["dotnet-root", "dotnet"],
		["npm", "node"],
		["osgeo", "osgeo4w"],
		["osgeo4w64", "osgeo4w"],
		["wbt", "whitebox"],
		["duckdb_spatial", "duckdb"],
		["daf", "opengis-daf"],
		["opengis_daf", "opengis-daf"]
	];
	for (const [alias, expected] of aliasPairs) {
		assert.equal(resolveRuntimeName(alias), expected, alias + " -> " + expected);
		assert.equal(Object.hasOwn(RUNTIME_DEFS, expected), true);
	}
	// RUNTIME_ALTERNATES / RUNTIME_SHARED_LIBRARIES only reference known ids.
	for (const [primary, alternates] of Object.entries(RUNTIME_ALTERNATES)) {
		assert.equal(Object.hasOwn(RUNTIME_DEFS, primary), true);
		for (const alternate of alternates) assert.equal(Object.hasOwn(RUNTIME_DEFS, alternate), true);
	}
	for (const [shared, owner] of Object.entries(RUNTIME_SHARED_LIBRARIES)) {
		assert.equal(Object.hasOwn(RUNTIME_DEFS, shared), true);
		assert.equal(Object.hasOwn(RUNTIME_DEFS, owner), true);
	}
});
