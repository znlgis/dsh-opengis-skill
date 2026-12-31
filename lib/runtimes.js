/**
 * Runtime and bundle catalogue for the OpenGIS skill pack.
 *
 * The 45 skills do not need 45 independent paths. Most of them share one
 * runtime (Java, .NET, Python, Docker, Node) or one installation bundle
 * (OSGeo4W, QGIS release / QGIS LTS); only a handful are truly standalone
 * tools. This module is the single source of truth for that grouping:
 *
 * - RUNTIME_IDS / RUNTIME_DEFS: the configurable runtimes, bundles and
 *   standalone tools in panel order, with the libraries each one covers.
 * - RUNTIME_LIBRARIES: library -> covering runtime (the primary owner when a
 *   library can be served by two lines, as QGIS release and LTS are).
 * - CATEGORIES: the skill categories shown in the grouped status view.
 *
 * QGIS ships two parallel lines: the current release (runtime id "qgis",
 * usually under apps/qgis or alongside qgis_process.exe) and the Long Term
 * Release (runtime id "qgis-ltr", usually under apps/qgis-ltr or its
 * qgis_process-qgis-ltr.bat wrapper). Both cover the "qgis" library.
 *
 * Discovery (lib/probe.js), config validation (lib/config.js), the advisor
 * (lib/advisor.js) and the panel (lib/panel.js) all read from this table.
 *
 * @module @dsh-gis/dsh-opengis-skill/runtimes
 */

/** Ordered runtime ids. */
export const RUNTIME_IDS = Object.freeze([
	"python",
	"java",
	"dotnet",
	"docker",
	"node",
	"osgeo4w",
	"qgis",
	"qgis-ltr",
	"whitebox",
	"duckdb",
	"opengis-daf"
]);

/** Runtime kinds: language, container, node, bundle or standalone. */
export const RUNTIME_KINDS = Object.freeze({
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

/** Short human label of each runtime, used by the panel and the missing-item hints. */
export const RUNTIME_LABELS = Object.freeze({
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

/**
 * Probe descriptors per runtime.
 *
 * - "binaries" are the executable base names a configured path may resolve to;
 * - "rootDirs" are root-relative directories scanned for bundle contents;
 * - "wrappers" are Windows batch wrapper basenames looked up under "<root>/bin"
 *   when no real executable is present (OSGeo4W / QGIS layouts);
 * - "libraries" lists the libraries a bundle covers;
 * - "exec" and "env" are descriptive metadata kept for consumers that render
 *   the runtime catalogue (panel/tests); probing reads "binaries"/"rootDirs"/
 *   "wrappers" and derives env in lib/probe.js.
 */
export const RUNTIME_DEFS = Object.freeze({
	java: Object.freeze({ kind: "language", exec: "java", binaries: ["java"], rootDirs: ["bin", "jre/bin"], env: ["JAVA_HOME"], libraries: ["geotools", "jts", "geometry-api-java", "opengis-utils-for-java"] }),
	dotnet: Object.freeze({ kind: "language", exec: "dotnet", binaries: ["dotnet"], rootDirs: [], env: ["DOTNET_ROOT"], libraries: ["projnet4geoapi", "nettopologysuite", "geometry-api-net", "opengis-utils-for-net", "mapsui", "sharpmap", "brutile"] }),
	python: Object.freeze({ kind: "language", exec: "python", binaries: ["python3", "python"], rootDirs: ["bin", "Scripts"], env: ["PYTHONHOME"], libraries: ["shapely", "geopandas", "geopipe-agent", "stac-cog-titiler", "geolibre"] }),
	docker: Object.freeze({ kind: "container", exec: "docker", binaries: ["docker"], rootDirs: ["bin"], env: [], libraries: ["postgis", "geoserver", "geoserver-cloud", "geonode", "opendronemap"] }),
	node: Object.freeze({ kind: "node", exec: null, binaries: [], rootDirs: [], env: [], libraries: ["openlayers", "leaflet", "maplibre-gl-js", "maplibre-native", "mapbox-gl-js", "cesiumjs", "deck-gl", "kepler-gl"] }),
	osgeo4w: Object.freeze({ kind: "bundle", exec: null, binaries: [], rootDirs: ["bin"], env: [], libraries: ["gdal", "proj", "grass", "pdal", "geos", "spatialite", "mapserver"] }),
	qgis: Object.freeze({ kind: "bundle", exec: "qgis_process", binaries: ["qgis_process", "qgis_mapserv.fcgi"], wrappers: ["qgis_process-qgis.bat", "qgis_process.bat"], rootDirs: ["bin", "apps/qgis/bin"], env: ["QGIS_PREFIX_PATH"], libraries: ["qgis"] }),
	"qgis-ltr": Object.freeze({ kind: "bundle", exec: "qgis_process", binaries: ["qgis_process", "qgis_mapserv.fcgi"], wrappers: ["qgis_process-qgis-ltr.bat"], rootDirs: ["bin", "apps/qgis-ltr/bin"], env: ["QGIS_PREFIX_PATH"], libraries: ["qgis"] }),
	whitebox: Object.freeze({ kind: "standalone", exec: "whitebox_tools", binaries: ["whitebox_tools"], rootDirs: [], env: [], libraries: ["whitebox"] }),
	duckdb: Object.freeze({ kind: "standalone", exec: "duckdb", binaries: ["duckdb"], rootDirs: ["bin"], env: [], libraries: ["duckdb-spatial"] }),
	"opengis-daf": Object.freeze({ kind: "standalone", exec: "daf", binaries: ["daf"], rootDirs: ["bin"], env: [], libraries: ["opengis-daf"] })
});

/**
 * Which runtime covers each library.
 *
 * Node workspace libraries, language libraries, bundles, standalone tools and
 * Docker services are all listed. "opengis-all" is the bundled index skill and
 * has no runtime. Multi-skill libraries (gdal -> gdal/gdal-api, qgis ->
 * qgis-process/pyqgis/qgis-server, geoserver -> geoserver/geoserver-rest-api)
 * are covered through their library entry.
 */
export const RUNTIME_LIBRARIES = Object.freeze({
	// Java runtime: one java executable covers every Java library skill.
	geotools: "java",
	jts: "java",
	"geometry-api-java": "java",
	"opengis-utils-for-java": "java",
	// .NET runtime.
	projnet4geoapi: "dotnet",
	nettopologysuite: "dotnet",
	"geometry-api-net": "dotnet",
	"opengis-utils-for-net": "dotnet",
	mapsui: "dotnet",
	sharpmap: "dotnet",
	brutile: "dotnet",
	// Python interpreters.
	shapely: "python",
	geopandas: "python",
	"geopipe-agent": "python",
	"stac-cog-titiler": "python",
	geolibre: "python",
	// Node workspace dependencies.
	openlayers: "node",
	leaflet: "node",
	"maplibre-gl-js": "node",
	"maplibre-native": "node",
	"mapbox-gl-js": "node",
	cesiumjs: "node",
	"deck-gl": "node",
	"kepler-gl": "node",
	// OSGeo4W bundle.
	gdal: "osgeo4w",
	proj: "osgeo4w",
	grass: "osgeo4w",
	pdal: "osgeo4w",
	geos: "osgeo4w",
	spatialite: "osgeo4w",
	mapserver: "osgeo4w",
	// QGIS bundle: covered by either the release or the LTS line.
	qgis: "qgis",
	// Standalone tools.
	whitebox: "whitebox",
	"duckdb-spatial": "duckdb",
	"opengis-daf": "opengis-daf",
	// Docker services.
	postgis: "docker",
	geoserver: "docker",
	"geoserver-cloud": "docker",
	geonode: "docker",
	opendronemap: "docker"
});

/**
 * Alternate runtime lines that also cover the primary runtime's libraries.
 * QGIS release and QGIS LTS each provide qgis_process, qgis_mapserv and PyQGIS,
 * so either one satisfies the "qgis" library.
 */
export const RUNTIME_ALTERNATES = Object.freeze({
	qgis: Object.freeze(["qgis", "qgis-ltr"])
});

/** Lines that reuse another runtime's library coverage. */
export const RUNTIME_SHARED_LIBRARIES = Object.freeze({
	"qgis-ltr": "qgis"
});

/**
 * Skill categories for the grouped status view.
 *
 * Order is the order the panel renders; every library and opengis-all appears
 * in exactly one category through categoryOfLibrary().
 */
export const CATEGORIES = Object.freeze([
	{ id: "index", label: "索引（无需本机工具）", description: "只提供流程导航，不需要安装或配置任何工具。" },
	{ id: "java", label: "Java 库", description: "共用同一个 Java 运行时；依赖由项目 Maven/Gradle 管理。" },
	{ id: "dotnet", label: ".NET 库", description: "共用同一个 .NET 运行时；依赖由项目 NuGet 管理。" },
	{ id: "python", label: "Python 包", description: "共用同一个 Python 解释器；包由 pip/conda/OSGeo4W 安装。" },
	{ id: "node", label: "Node / 前端库", description: "不需要配置路径；依赖装在项目 node_modules 即可。" },
	{ id: "bundle", label: "OSGeo4W 套装", description: "一个 OSGeo4W 根目录同时提供 GDAL、PROJ、GRASS、PDAL、GEOS、SpatiaLite、MapServer。" },
	{ id: "qgis", label: "QGIS 套装", description: "一个 QGIS 根目录同时提供 qgis_process、qgis_mapserv 与 PyQGIS；正式版与 LTS 任选其一或都安装。" },
	{ id: "standalone", label: "独立工具", description: "各自一个可执行文件，路径互不共用。" },
	{ id: "service", label: "容器与服务", description: "由 Docker 提供（只显示镜像状态，不自动拉取）。" }
]);

/** Map each runtime to the status category it belongs to. */
const RUNTIME_CATEGORY = Object.freeze({
	java: "java",
	dotnet: "dotnet",
	python: "python",
	node: "node",
	osgeo4w: "bundle",
	qgis: "qgis",
	"qgis-ltr": "qgis",
	whitebox: "standalone",
	duckdb: "standalone",
	"opengis-daf": "standalone",
	docker: "service"
});

/**
 * Resolve a runtime id from an id or a common alias.
 *
 * @param name - raw runtime name.
 * @returns the canonical runtime id, or undefined.
 */
export function resolveRuntimeName(name) {
	if (typeof name !== "string") return undefined;
	const needle = name.trim().toLowerCase();
	if (Object.hasOwn(RUNTIME_DEFS, needle)) return needle;
	if (needle === "jdk" || needle === "jre" || needle === "java_home") return "java";
	if (needle === "dotnet-sdk" || needle === "dotnet-root" || needle === "net") return "dotnet";
	if (needle === "py" || needle === "python3" || needle === "python.exe") return "python";
	if (needle === "nodejs" || needle === "npm" || needle === "node-modules") return "node";
	if (needle === "osgeo" || needle === "osgeo4w64" || needle === "qgis-osgeo4w") return "osgeo4w";
	if (needle === "qgis-ltr" || needle === "qgis-lts" || needle === "qgis_ltr" || needle === "qgis_lts" || needle === "qgis ltr" || needle === "qgis lts" || needle === "qgis_process-qgis-ltr") return "qgis-ltr";
	if (needle === "qgis" || needle === "qgis-release" || needle === "qgis_process" || needle === "qgis_process-qgis" || needle === "qgis-server") return "qgis";
	if (needle === "whitebox_tools" || needle === "whitebox-tools" || needle === "wbt") return "whitebox";
	if (needle === "duckdb-spatial" || needle === "duckdb_spatial") return "duckdb";
	if (needle === "daf" || needle === "opengis-daf" || needle === "opengis_daf") return "opengis-daf";
	return undefined;
}

/**
 * All runtime ids, in panel order.
 *
 * @returns the runtime ids.
 */
export function runtimeIds() {
	return [...RUNTIME_IDS];
}

/**
 * The primary runtime that covers one library, when any.
 *
 * @param library - canonical library id.
 * @returns the runtime id, or undefined for a library without a runtime.
 */
export function runtimeOfLibrary(library) {
	return Object.hasOwn(RUNTIME_LIBRARIES, library) ? RUNTIME_LIBRARIES[library] : undefined;
}

/**
 * Every runtime line that can satisfy one library.
 *
 * QGIS libraries return ["qgis", "qgis-ltr"]; other libraries return their
 * single runtime or an empty list.
 *
 * @param library - canonical library id.
 * @returns the runtime ids, primary line first.
 */
export function runtimesOfLibrary(library) {
	const primary = runtimeOfLibrary(library);
	if (primary === undefined) return [];
	const alternates = RUNTIME_ALTERNATES[primary];
	return alternates === undefined ? [primary] : [...alternates];
}

/**
 * The libraries covered by one runtime.
 *
 * @param runtime - canonical runtime id.
 * @returns the covered library ids.
 */
export function librariesOfRuntime(runtime) {
	const owner = Object.hasOwn(RUNTIME_SHARED_LIBRARIES, runtime) ? RUNTIME_SHARED_LIBRARIES[runtime] : runtime;
	return Object.entries(RUNTIME_LIBRARIES)
		.filter(([, covering]) => covering === owner)
		.map(([library]) => library);
}

/**
 * The status category of one library.
 *
 * @param library - canonical library id.
 * @returns the category id from CATEGORIES.
 */
export function categoryOfLibrary(library) {
	if (library === "opengis-all") return "index";
	const runtime = runtimeOfLibrary(library);
	return runtime === undefined ? "standalone" : (RUNTIME_CATEGORY[runtime] ?? "standalone");
}

/**
 * The status category of one runtime.
 *
 * @param runtime - canonical runtime id.
 * @returns the category id from CATEGORIES.
 */
export function categoryOfRuntime(runtime) {
	return RUNTIME_CATEGORY[runtime] ?? "standalone";
}

/**
 * Every library id in one status category, in catalog order.
 *
 * @param category - category id.
 * @param libraries - catalog library ids (defaults to the covered libraries).
 * @returns the matching library ids.
 */
export function librariesInCategory(category, libraries = Object.keys(RUNTIME_LIBRARIES)) {
	return libraries.filter((library) => categoryOfLibrary(library) === category);
}

/**
 * Human label of one runtime, falling back to its id.
 *
 * @param runtime - runtime id.
 * @returns the label.
 */
export function runtimeLabel(runtime) {
	return Object.hasOwn(RUNTIME_LABELS, runtime) ? RUNTIME_LABELS[runtime] : runtime;
}

/**
 * Whether a runtime is a language runtime rather than a bundle or tool.
 *
 * @param runtime - runtime id.
 * @returns whether its kind is "language".
 */
export function isLanguageRuntime(runtime) {
	return RUNTIME_KINDS[runtime] === "language";
}
