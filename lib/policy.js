/**
 * Pre-execution guard for GIS commands and scripts ("tools/pre-execute").
 *
 * The guard is deliberately narrow. It only looks at calls it can classify
 * with confidence from the tool name, the arguments and the session's
 * confirmed plan:
 *
 * - "run_code", terminals and shells are never blocked: programs executed
 *   inside them cannot be inspected here, and the plan's guard is not meant
 *   to break the normal PTC/terminal execution paths.
 * - read-only probes ("--version", "--help", "gdalinfo -json" without
 *   writes, "pip list", "docker --version" …) and anything unrelated to GIS
 *   are allowed through.
 * - a clearly identifiable GIS operation (a recipe executable or absolute
 *   path invoking one, a Python script importing a GIS binding, a SQL
 *   statement with spatial functions, "npm install <GIS package>" …) needs a
 *   matching confirmed or direct plan for the current session; otherwise the
 *   call is denied with an actionable message.
 * - when the classification is uncertain, the call is allowed: "when in
 *   doubt, pass".
 *
 * The guard never rewrites arguments (the host explicitly forbids that);
 * "configuration first" execution relies on the confirmed plan's absolute
 * paths. It does not replace the host's approval or sandbox rules.
 *
 * @module @dsh-gis/dsh-opengis-skill/policy
 */

import { librariesOfBinary } from "./recipes.js";

/** Return the last path segment of a token, handling both separators. */
function baseName(token) {
	const normalized = String(token).replaceAll("\\", "/");
	return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** Tool names the guard must never block. */
const NEVER_BLOCKED_TOOLS = Object.freeze(["run_code"]);

/** Tool names whose arguments are shell command strings. */
const COMMAND_TOOLS = Object.freeze(["bash", "pwsh", "ops_bash", "shell", "sh", "zsh", "cmd", "powershell", "terminal_send"]);

/** Reasons returned by the guard. */
export const DENY_REASON = "GIS 任务需先调用 opengis_decide 完成选型与确认，并按返回的已确认方案（路径、用法）执行。";

/** Read-only flags whose presence means "just probing". */
const READONLY_FLAGS = /(?:^|\s)(?:--version|--help|-V|-h|-version|version|help|-?list|ls|info|--summary|--json|--metadata|--formats|--drivers|--debug|show|status)(?=\s|$)/iu;

/** Command tokens that make a probe read-only rather than an operation. */
const WRITE_TOKENS = /\s(?:-f\s+\S+|--outfile|--output|-o\s+\S+|--destination|convert|translate|warp|translate|mosaic|-r\s+\S+|--overwrite|-overwrite|run\s+native:)/iu;

/** Python module imports that mark a GIS script. */
const PYTHON_IMPORT = /(?:^|[;\n(\x22'\x60]\s*|\s)(?:from|import)\s+(osgeo|gdal|ogr|shapely|geopandas|rasterio|pyproj|fiona|duckdb|pyqgis|qgis|grass|pdal|whitebox|geolibre|geopipe_agent|stac|titiler|pystac)\b/gu;

/** SQL shell binaries that are only GIS operations when the SQL is spatial. */
const SQL_CLIENTS = new Set(["psql", "spatialite", "spatialite_tool", "duckdb", "sqlite3"]);

/** Binaries whose plain invocation is a read-only query when no write token is present. */
const QUERY_BINARIES = new Set(["gdalinfo", "ogrinfo", "projinfo", "gdal-config", "geos-config", "gdal-config", "qgis_process", "mapserv", "pdal"]);

/** SQL spatial functions that mark a spatial statement. */
const SPATIAL_SQL = /\b(?:ST_[A-Za-z]+|PostGIS|SpatiaLite|mod_spatialite|InitSpatialMetaData|AddGeometryColumn|CreateSpatialIndex|spatialite)\b/iu;

/** Package names that mark a GIS dependency or tool install. */
const GIS_PACKAGE = /(?:^|[\s@/])(gdal|ogr|qgis|pyqgis|geopandas|shapely|rasterio|pyproj|fiona|pdal|grass|whitebox|whitebox_tools|duckdb|spatialite|postgis|geoserver|geonode|mapserver|geotools|jts|opendronemap|odm|maplibre-gl|maplibre-gl-js|leaflet|openlayers|ol|cesium|deck\.gl|kepler\.gl|mapbox-gl|bruile|brutile|mapsui|sharpmap|nettopologysuite|projnet4geoapi|stac|titiler|rio-cogeo|geolibre|geopipe-agent|opengis-daf|opengis\.utils|ogu4j|osgeo4w|gdal-tools)(?:@|\s|$|\/)/iu;

/** Test-only environment variable that disables the guard. */
export const SKIP_ENV = "OPENGIS_GUARD_DISABLED";

/**
 * Flatten the textual content of a tool call's arguments.
 *
 * Only string values are inspected (commands, scripts, queries); object keys
 * and numbers are ignored so a data payload cannot look like a command.
 *
 * @param args - exec.arguments.
 * @returns the joined text of all string leaves.
 */
export function argumentText(args) {
	const parts = [];
	const visit = (value, depth) => {
		if (depth > 6 || value === null || value === undefined) return;
		if (typeof value === "string") {
			parts.push(value);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) visit(item, depth + 1);
			return;
		}
		if (typeof value === "object") {
			for (const item of Object.values(value)) visit(item, depth + 1);
		}
	};
	visit(args, 0);
	return parts.join("\n");
}

/**
 * Tokenize one shell-ish command line into simple tokens.
 *
 * Quotes are stripped; pipes, semicolons, && and || split segments.
 *
 * @param text - the command line.
 * @returns { tokens, segments }.
 */
export function tokenizeCommand(text) {
	const normalized = String(text ?? "").replace(/&&|\|\||[;|\n]/gu, " && ");
	const segments = [];
	for (const segment of normalized.split(/\s*&&\s*/u)) {
		const tokens = [];
		const pattern = /"([^"]*)"|'([^']*)'|(\S+)/gu;
		for (const match of segment.matchAll(pattern)) {
			const token = match[1] ?? match[2] ?? match[3] ?? "";
			if (token.length > 0 && !/^[(){}]+$/u.test(token) && token !== "&") tokens.push(token);
		}
		if (tokens.length > 0) segments.push(tokens);
	}
	return { tokens: segments.flat(), segments };
}

/**
 * Classify one executable token: strip environment prefixes, paths and extensions.
 *
 * @param token - one raw token.
 * @returns { name, library, path } where name is the lowercase base name.
 */
export function classifyExecutable(token) {
	const raw = String(token ?? "").trim();
	const name = raw.split(/[\\/]/u).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/iu, "");
	const owners = librariesOfBinary(name);
	return { name, library: owners[0] ?? null, libraries: owners, path: /[\\/]/u.test(raw) ? raw : null };
}

/** Report whether a token is an environment assignment prefix like FOO=bar. */
function isEnvAssignment(token) {
	return /^[A-Za-z_][A-Za-z0-9_]*=/u.test(token);
}

/** Strip leading environment assignments and wrappers from one segment. */
export function commandOfSegment(segment) {
	let index = 0;
	while (index < segment.length && isEnvAssignment(segment[index])) index += 1;
	if (index >= segment.length) return undefined;
	const wrapper = segment[index].toLowerCase();
	if (/^(?:sudo|env|time|nohup|nice|timeout|command|xargs|which|where)$/u.test(wrapper)) {
		return commandOfSegment(segment.slice(index + 1));
	}
	if (/^(?:python|python3|py|python\.exe|py\.exe)$/u.test(baseName(segment[index]).toLowerCase())) {
		return { kind: "python", token: segment[index], args: segment.slice(index + 1) };
	}
	return { kind: "executable", token: segment[index], args: segment.slice(index + 1) };
}

/**
 * Report whether a command segment is a read-only probe.
 *
 * @param command - commandOfSegment() result.
 * @returns whether the segment only reads version/help/metadata.
 */
export function isReadOnlySegment(command) {
	if (command === undefined) return true;
	const args = command.args ?? [];
	const joined = args.join(" ");
	if (command.kind === "python") {
		// A python -c snippet that does not import a GIS module or write data is read-only/unrelated.
		if (args.includes("-m") && /^(?:pip|conda|mamba)$/u.test(args[args.indexOf("-m") + 1] ?? "")) return true;
		return false;
	}
	const { name } = classifyExecutable(command.token);
	if (name === "npm" || name === "pnpm" || name === "yarn") {
		const sub = args[0]?.toLowerCase() ?? "";
		return ["ls", "list", "view", "info", "show", "why", "outdated", "config", "version", "--version", "-v"].includes(sub);
	}
	if (name === "pip" || name === "pip3" || name === "conda" || name === "mamba") {
		const sub = args[0]?.toLowerCase() ?? "";
		return ["list", "show", "freeze", "info", "search", "--version", "-v", "config"].includes(sub);
	}
	if (name === "docker") {
		const sub = args[0]?.toLowerCase() ?? "";
		if (["images", "image", "ps", "info", "version", "--version", "inspect", "logs", "pull", "build", "run", "compose", "exec", "system"].includes(sub)) {
			// "docker run/exec/compose" execute things and are not read-only.
			return !["run", "exec", "compose"].includes(sub) || sub === "compose" && (args[1] ?? "").toLowerCase() === "config";
		}
		return true;
	}
	if (name === "curl" || name === "wget") return true;
	if (name === "git" && ["status", "log", "diff", "--version"].includes(args[0]?.toLowerCase() ?? "")) return true;
	// Vector/raster query binaries (ogrinfo, gdalinfo, projinfo) are read-only
	// unless the arguments plainly write.
	if (["ogrinfo", "gdalinfo", "projinfo", "gdalsrsinfo", "gdal-config", "geos-config"].includes(name) && !/\s(?:-f\s+\S+|--outfile|--output|--config|-o\s+\S+)/iu.test(" " + joined + " ")) return true;
	// A version/help flag with no write-ish argument is a probe.
	const hasReadFlag = args.some((arg) => /^(?:--version|--help|-V|-h|-?version|-?help|--formats|--drivers)$/iu.test(arg));
	if (hasReadFlag) return true;
	// gdalinfo/ogrinfo/projinfo (and qgis_process list/help, pdal info) are query tools
	// unless the arguments plainly write or transform data.
	if (QUERY_BINARIES.has(name) && !WRITE_TOKENS.test(" " + joined + " ")) {
		if (name === "qgis_process") return /^(?:(?:list|help|plugins)(?:\s+.*)?|--version)?$/iu.test(joined.trim());
		if (name === "pdal") return /^info\b/iu.test(joined.trim());
		if (name === "mapserv") return /^-v\b|--version/iu.test(joined.trim());
		return true;
	}
	if (READONLY_FLAGS.test(" " + joined + " ") && !WRITE_TOKENS.test(" " + joined + " ")) return true;
	return false;
}

/**
 * Find the GIS binaries referenced by one command text.
 *
 * @param text - command text.
 * @returns the referenced { name, path, library } entries, in order.
 */
export function findGisBinaries(text) {
	const found = [];
	const seen = new Set();
	const { segments } = tokenizeCommand(text);
	for (const segment of segments) {
		for (let index = 0; index < segment.length; index += 1) {
			const token = segment[index];
			if (isEnvAssignment(token)) continue;
			const info = classifyExecutable(token);
			if (info.libraries.length > 0 && !seen.has(info.name)) {
				seen.add(info.name);
				found.push({ name: info.name, path: info.path, library: info.library });
			}
		}
	}
	// Mentions inside python -c strings or quoted script bodies are caught too.
	for (const match of String(text ?? "").matchAll(/(?<![A-Za-z0-9_-])([A-Za-z0-9_.-]+)(?:\.exe)?(?=\s)/gu)) {
		const info = classifyExecutable(match[1]);
		if (info.libraries.length > 0 && !seen.has(info.name)) {
			seen.add(info.name);
			found.push({ name: info.name, path: null, library: info.library });
		}
	}
	return found;
}

/**
 * Inspect one command text and classify it as read-only, unrelated, or GIS operation.
 *
 * @param text - the command line or script.
 * @returns { kind: "probe" | "unrelated" | "gis" | "uncertain", libraries, binaries, write }.
 */
export function analyzeCommandText(text) {
	const source = String(text ?? "");
	if (source.trim().length === 0) return { kind: "unrelated", libraries: [], binaries: [], write: false };
	const { segments } = tokenizeCommand(source);
	const allReadOnly = segments.length > 0 && segments.every((segment) => isReadOnlySegment(commandOfSegment(segment)));
	const binaries = findGisBinaries(source);
	const libraries = [...new Set(binaries.map((binary) => binary.library).filter((library) => typeof library === "string"))];
	const pythonImport = PYTHON_IMPORT.test(source);
	const spatialSql = SPATIAL_SQL.test(source);
	const install = /\b(?:npm|pnpm|yarn)\s+(?:install|add|i)\b|\b(?:pip|pip3|conda|mamba)\s+install\b|\bdotnet\s+add\s+package\b|\bmvn\s+.*(?:dependency|install)\b|\bapt(?:-get)?\s+install\b|\bbrew\s+install\b|\bingest/iu.test(source) && GIS_PACKAGE.test(source);
	const write = WRITE_TOKENS.test(" " + source + " ") || /\b(?:rm|mv|cp|mkdir|tar|unzip|curl\s+-o|wget\s+-O)\b/iu.test(source) || /(?:>|>>)\s*\S/u.test(source);
	if (allReadOnly && !pythonImport && !spatialSql && !install) return { kind: "probe", libraries, binaries, write: false };
	// SQL clients (psql/spatialite/duckdb/sqlite3) are only GIS operations when the
	// statement itself is spatial; a plain SELECT 1 or psql --version is not.
	const sqlClientBinaries = binaries.filter((binary) => !SQL_CLIENTS.has(binary.name));
	if (libraries.length > 0 && (sqlClientBinaries.length > 0 || spatialSql)) return { kind: "gis", libraries, binaries, write: true };
	if (pythonImport) {
		PYTHON_IMPORT.lastIndex = 0;
		const modules = [...source.matchAll(PYTHON_IMPORT)].map((match) => match[1]);
		const pyLibraries = [...new Set(modules.map(moduleLibrary).filter((library) => library !== null))];
		return { kind: "gis", libraries: pyLibraries, binaries: [], write: true, python: true };
	}
	if (spatialSql && /\b(?:psql|spatialite|duckdb|sqlite3|psql\s|CREATE\s+TABLE|INSERT|UPDATE|DELETE|ALTER)\b/iu.test(source)) {
		return { kind: "gis", libraries: ["postgis"], binaries: [], write: true, sql: true };
	}
	if (install) {
		const { libraries: pkgLibraries } = packageLibraries(source);
		return { kind: "gis", libraries: pkgLibraries, binaries: [], write: true, install: true, packages: packageNames(source) };
	}
	return { kind: "unrelated", libraries: [], binaries: [], write };
}

/** Map a Python module name to the library id owning it. */
function moduleLibrary(module) {
	const table = { osgeo: "gdal", gdal: "gdal", ogr: "gdal", shapely: "shapely", geopandas: "geopandas", rasterio: "gdal", pyproj: "proj", fiona: "gdal", duckdb: "duckdb-spatial", pyqgis: "qgis", qgis: "qgis", grass: "grass", pdal: "pdal", whitebox: "whitebox", geolibre: "geolibre", geopipe_agent: "geopipe-agent", stac: "stac-cog-titiler", titiler: "stac-cog-titiler", pystac: "stac-cog-titiler" };
	return Object.hasOwn(table, module) ? table[module] : null;
}

/** Extract package-like tokens from an install command. */
function packageNames(source) {
	const names = [];
	for (const match of String(source).matchAll(/[A-Za-z][A-Za-z0-9_.@/-]*/gu)) {
		const name = match[0].toLowerCase();
		if (GIS_PACKAGE.test(" " + name + " ")) names.push(name);
	}
	return [...new Set(names)];
}

/** Map package names found in an install command to library ids. */
function packageLibraries(source) {
	const table = { gdal: "gdal", ogr: "gdal", qgis: "qgis", pyqgis: "qgis", geopandas: "geopandas", shapely: "shapely", rasterio: "gdal", pyproj: "proj", fiona: "gdal", pdal: "pdal", grass: "grass", whitebox: "whitebox", whitebox_tools: "whitebox", duckdb: "duckdb-spatial", spatialite: "spatialite", postgis: "postgis", geoserver: "geoserver", geonode: "geonode", mapserver: "mapserver", geotools: "geotools", jts: "jts", opendronemap: "opendronemap", odm: "opendronemap", "maplibre-gl": "maplibre-gl-js", leaflet: "leaflet", openlayers: "openlayers", ol: "openlayers", cesium: "cesiumjs", "deck.gl": "deck-gl", "kepler.gl": "kepler-gl", "mapbox-gl": "mapbox-gl-js", brutile: "brutile", mapsui: "mapsui", sharpmap: "sharpmap", nettopologysuite: "nettopologysuite", projnet4geoapi: "projnet4geoapi", stac: "stac-cog-titiler", titiler: "stac-cog-titiler", "rio-cogeo": "stac-cog-titiler", geolibre: "geolibre", "geopipe-agent": "geopipe-agent", "opengis-daf": "opengis-daf", "opengis.utils": "opengis-utils-for-net", ogu4j: "opengis-utils-for-java", osgeo4w: "gdal" };
	const libraries = [];
	for (const name of packageNames(source)) {
		for (const [key, library] of Object.entries(table)) {
			if (name === key || name.endsWith("/" + key) || name.includes(key)) {
				if (!libraries.includes(library)) libraries.push(library);
				break;
			}
		}
	}
	return { libraries };
}

/** Report whether a tool call is a shell/terminal/command tool. */
export function isCommandTool(name) {
	return COMMAND_TOOLS.includes(name);
}

/** Report whether a tool name is explicitly never blocked. */
export function isNeverBlocked(name) {
	return NEVER_BLOCKED_TOOLS.includes(name);
}

/**
 * Analyze one tool call for the pre-execute guard.
 *
 * @param exec - ToolExecution { name, arguments, agent }.
 * @param options - { intent, isShellTool? }.
 * @returns { decision: "allow" | "deny", reason?, analysis? }.
 */
export function evaluateCall(exec, options = {}) {
	const name = typeof exec?.name === "string" ? exec.name : "";
	if (name.length === 0 || isNeverBlocked(name)) return { decision: "allow", reason: "never-blocked-or-unknown-tool" };
	const isShell = typeof options.isShellTool === "function" ? options.isShellTool : isCommandTool;
	if (isShell(name) !== true) return { decision: "allow", reason: "not-a-command-tool" };
	const args = exec?.arguments;
	const text = argumentText(args);
	const analysis = analyzeCommandText(text);
	if (analysis.kind === "probe" || analysis.kind === "unrelated" || analysis.kind === "uncertain") {
		return { decision: "allow", reason: analysis.kind, analysis };
	}
	// GIS operation: must match the session's confirmed/direct plan.
	const intent = options.intent;
	const match = intent?.matches?.(exec?.agent, { libraries: analysis.libraries, binaries: analysis.binaries.map((binary) => binary.name) });
	if (match?.ok === true) return { decision: "allow", reason: "matches-confirmed-plan", analysis, record: match.record };
	// A plan for another library exists but this call does not match it.
	return { decision: "deny", reason: denyReason(analysis, match), analysis };
}

/** Compose the actionable deny reason for one GIS call. */
function denyReason(analysis, match) {
	const libraries = analysis.libraries.length > 0 ? "（涉及：" + analysis.libraries.join(", ") + "）" : "";
	const state = match?.reason === "different-library" ? "当前会话已确认的方案与该调用不一致：" : match?.reason === "no-confirmed-plan" ? "当前任务尚未确认 GIS 方案：" : "";
	return state + DENY_REASON + libraries;
}

/**
 * Create the pre-execute listener that delegates to evaluateCall().
 *
 * The listener never throws: any internal failure falls through to next(),
 * because a broken guard must not block unrelated tool calls. When the
 * environment disables the guard (SKIP_ENV) every call passes.
 *
 * @param options - { intent, environment?, isShellTool?: (name) => boolean }.
 * @returns async (exec, next) => PreToolDecision.
 */
export function createPreExecuteListener(options = {}) {
	const environment = options.environment ?? process.env;
	const isShellTool = options.isShellTool ?? isCommandTool;
	return async function onPreExecute(exec, next) {
		try {
			if (environment?.[SKIP_ENV] === "1") return next();
			const verdict = evaluateCall(exec, { intent: options.intent, isShellTool });
			if (verdict.decision === "deny") return { kind: "deny", reason: verdict.reason };
		} catch {
			// Fall through: an unrecognized call is always allowed.
		}
		return next();
	};
}