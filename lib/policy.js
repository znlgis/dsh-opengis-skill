/**
 * Pre-execution guard for GIS commands and scripts ("tools/pre-execute").
 *
 * The guard is deliberately narrow. It only looks at calls it can classify
 * with confidence from the tool name, the arguments and the session's
 * confirmed plan:
 *
 * - "run_code" is never blocked: programs executed inside it cannot be
 *   inspected here, and the plan's guard is not meant to break the normal
 *   PTC execution path.
 * - shell/terminal tools are inspected only at executable positions (segment
 *   start after env assignments and wrappers, inline shell -c scripts, docker
 *   run/exec images and commands); ordinary arguments, redirect targets and
 *   text words never mark a call as GIS.
 * - read-only probes ("--version", "--help", "gdalinfo -json" without
 *   writes, "pip list", "docker --version" …) and anything unrelated to GIS
 *   are allowed through.
 * - a clearly identifiable GIS operation (a recipe executable or absolute
 *   path invoking one, a Python script importing a GIS binding, a SQL
 *   statement with spatial functions, "npm install <GIS package>" …) needs a
 *   matching confirmed or direct plan for the current session; otherwise the
 *   call is denied with an actionable message.
 * - anything that cannot be classified as probe, unrelated or a clear GIS
 *   operation is treated as unrelated and allowed: "when in doubt, pass".
 *
 * The guard never rewrites arguments (the host explicitly forbids that);
 * "configuration first" execution relies on the confirmed plan's absolute
 * paths. It does not replace the host's approval or sandbox rules.
 *
 * @module @dsh-gis/dsh-opengis-skill/policy
 */

import { RECIPES, librariesOfBinary } from "./recipes.js";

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

/** True help/version flags: the only generic flags that mean "just probing". */
const READONLY_FLAGS = /^(?:(?:--?|-\?)?(?:version|help)|-V|-h|-\?)$/iu;

/** Command tokens that make a probe read-only rather than an operation. */
const WRITE_TOKENS = /\s(?:-f\s+\S+|--outfile|--output|-o\s+\S+|--destination|convert|translate|warp|mosaic|--overwrite|-overwrite|run\s+native:)/iu;

/** Python module imports that mark a GIS script (stateless test plus global scan). */
const PYTHON_IMPORT_PATTERN = String.raw`(?:^|[;\n(\x22'\x60]\s*|\s)(?:from|import)\s+(osgeo|gdal|ogr|shapely|geopandas|rasterio|pyproj|fiona|duckdb|pyqgis|qgis|grass|pdal|whitebox|geolibre|geopipe_agent|stac|titiler|pystac)\b`;
const PYTHON_IMPORT_TEST = new RegExp(PYTHON_IMPORT_PATTERN, "u");
const PYTHON_IMPORT_ALL = new RegExp(PYTHON_IMPORT_PATTERN, "gu");

/** SQL shell binaries that are only GIS operations when the SQL is spatial. */
const SQL_CLIENTS = new Set(["psql", "spatialite", "spatialite_tool", "duckdb", "sqlite3"]);

/** Binaries whose plain invocation is a read-only query when no write token is present. */
const QUERY_BINARIES = new Set(["gdalinfo", "ogrinfo", "projinfo", "gdalsrsinfo", "gdal-config", "geos-config", "qgis_process", "mapserv", "pdal"]);

/** SQL spatial functions that mark a spatial statement. */
const SPATIAL_SQL = /\b(?:ST_[A-Za-z]+|PostGIS|SpatiaLite|mod_spatialite|InitSpatialMetaData|AddGeometryColumn|CreateSpatialIndex|spatialite|(?:INSTALL|LOAD)\s+spatial)\b/iu;

/** Package names that mark a GIS dependency or tool install. */
const GIS_PACKAGE = /(?:^|[\s@/:.=+-])(gdal|ogr|qgis|pyqgis|geopandas|shapely|rasterio|pyproj|fiona|pdal|grass|whitebox|whitebox_tools|duckdb|spatialite|postgis|geoserver|geonode|mapserver|geotools|jts|opendronemap|odm|maplibre-gl|maplibre-gl-js|leaflet|openlayers|ol|cesium|deck\.gl|kepler\.gl|mapbox-gl|brutile|mapsui|sharpmap|nettopologysuite|projnet4geoapi|stac|titiler|rio-cogeo|geolibre|geopipe-agent|opengis-daf|opengis\.utils|ogu4j|osgeo4w|gdal-tools)(?=$|[\s/@:=<>~!.,;'+ -])/iu;

/** Shell executables whose -c / /c script string is inspected recursively. */
const SHELL_BINARIES = new Set(["sh", "bash", "zsh", "dash", "ksh", "cmd", "powershell", "pwsh"]);

/** Runtimes that are shared by many libraries and never mark a GIS call on their own. */
const SHARED_RUNTIMES = new Set(["dotnet", "java"]);

/** Wrappers that execute the next token as a command. */
const WRAPPER_NAMES = new Set(["sudo", "env", "time", "nohup", "nice", "timeout", "command", "xargs"]);

/** Read-only lookup wrappers: they inspect the wrapped executable without running it. */
const LOOKUP_WRAPPERS = new Set(["which", "where"]);

/** Maximum wrapper hops when resolving the executable position of one segment. */
const MAX_WRAPPER_DEPTH = 32;

/** Maximum nested shell/docker recursion depth. */
const MAX_NESTING_DEPTH = 8;

/** Image name to owning library, derived from the recipes. */
const IMAGE_OWNERS = (() => {
	const owners = new Map();
	for (const recipe of Object.values(RECIPES)) {
		for (const image of recipe.images ?? []) {
			const key = image.toLowerCase();
			if (!owners.has(key)) owners.set(key, []);
			if (!owners.get(key).includes(recipe.library)) owners.get(key).push(recipe.library);
		}
	}
	return owners;
})();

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
 * Quotes are stripped; pipes, semicolons, newlines, &&, || and single &
 * split segments. Redirections such as 2>&1, >&2 and &>file stay inside one
 * token, and a PowerShell call operator (&) at the start of a segment is
 * dropped instead of splitting the command.
 *
 * @param text - the command line.
 * @returns { tokens, segments }.
 */
export function tokenizeCommand(text) {
	const source = String(text ?? "");
	const segments = [];
	let tokens = [];
	let current = "";
	let hasToken = false;
	let quote = null;
	const pushToken = () => {
		if (!hasToken) return;
		const token = current;
		current = "";
		hasToken = false;
		if (token.length > 0 && !/^[(){}]+$/u.test(token)) tokens.push(token);
	};
	const pushSegment = () => {
		pushToken();
		if (tokens.length > 0) segments.push(tokens);
		tokens = [];
	};
	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		if (quote !== null) {
			if (character === quote) quote = null;
			else current += character;
			hasToken = true;
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			hasToken = true;
			continue;
		}
		if (character === " " || character === "\t" || character === "\r") {
			pushToken();
			continue;
		}
		if (character === "\n" || character === ";" || character === "|") {
			if (character === "|" && source[index + 1] === "|") index += 1;
			pushSegment();
			continue;
		}
		if (character === "&") {
			const previous = index === 0 ? "" : source[index - 1];
			const next = source[index + 1] ?? "";
			if (next === "&") {
				index += 1;
				pushSegment();
				continue;
			}
			if (previous === ">" || previous === "<" || next === ">" || next === "<") {
				current += character;
				hasToken = true;
				continue;
			}
			if (tokens.length === 0 && current.length === 0) {
				// PowerShell call operator at the start of a segment: keep the command.
				continue;
			}
			pushSegment();
			continue;
		}
		current += character;
		hasToken = true;
	}
	pushSegment();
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

/**
 * Skip one wrapper's options and arguments.
 *
 * @param segment - token list of one segment.
 * @param start - index right after the wrapper token.
 * @param wrapper - lowercase wrapper name.
 * @returns the index of the wrapped command candidate.
 */
function wrapperTargetIndex(segment, start, wrapper) {
	let index = start;
	if (wrapper === "env") {
		while (index < segment.length) {
			const token = segment[index];
			if (isEnvAssignment(token)) index += 1;
			else if (token === "-u" || token === "--unset" || token === "-C" || token === "--chdir" || token === "-S" || token === "--split-string") index += 2;
			else if (token.startsWith("-")) index += 1;
			else break;
		}
		return index;
	}
	if (wrapper === "sudo") {
		const value = new Set(["-u", "--user", "-g", "--group", "-C", "--close-from", "-h", "--host", "-p", "--prompt", "-r", "--role", "-t", "--type", "-U", "--other-user", "-D", "--chdir", "-R", "--chroot"]);
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") {
			if (segment[index] === "--") return index + 1;
			index += value.has(segment[index]) ? 2 : 1;
		}
		return index;
	}
	if (wrapper === "timeout") {
		const value = new Set(["-s", "--signal", "-k", "--kill-after"]);
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") {
			if (segment[index] === "--") {
				index += 1;
				break;
			}
			index += value.has(segment[index]) ? 2 : 1;
		}
		if (index < segment.length && /^\d+(?:\.\d+)?[smhd]?$/u.test(segment[index])) index += 1;
		return index;
	}
	if (wrapper === "nice") {
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") {
			index += segment[index] === "-n" || segment[index] === "--adjustment" ? 2 : 1;
		}
		return index;
	}
	if (wrapper === "time") {
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") {
			index += segment[index] === "-o" || segment[index] === "--output" || segment[index] === "-f" || segment[index] === "--format" ? 2 : 1;
		}
		return index;
	}
	if (wrapper === "command") {
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") {
			if (segment[index] === "--") return index + 1;
			index += 1;
		}
		return index;
	}
	if (wrapper === "xargs") {
		const value = new Set(["-n", "--max-args", "-P", "--max-procs", "-I", "--replace", "-L", "--max-lines", "-d", "--delimiter", "-E", "--eof", "-a", "--arg-file", "-s", "--max-chars", "--process-slot-var"]);
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") {
			if (segment[index] === "--") return index + 1;
			index += value.has(segment[index]) ? 2 : 1;
		}
		return index;
	}
	if (wrapper === "which" || wrapper === "where") {
		while (index < segment.length && segment[index].startsWith("-") && segment[index] !== "-") index += 1;
		return index;
	}
	return index;
}

/**
 * Resolve the executable position of one segment, skipping environment
 * assignments and wrappers. Wrapper hops are bounded so pathological input
 * cannot recurse without limit.
 *
 * @param segment - token list of one segment.
 * @param options - { lookup } skips which/where too; { maxDepth } bounds hops.
 * @returns the index of the executable token, or -1 when none is found.
 */
function executableIndexOf(segment, options = {}) {
	const lookup = options.lookup === true;
	const maxDepth = options.maxDepth ?? MAX_WRAPPER_DEPTH;
	let index = 0;
	let hops = 0;
	while (index < segment.length && hops <= maxDepth) {
		while (index < segment.length && isEnvAssignment(segment[index])) index += 1;
		if (index >= segment.length) return -1;
		const base = baseName(segment[index]).toLowerCase();
		if (!WRAPPER_NAMES.has(base) && !(lookup && LOOKUP_WRAPPERS.has(base))) return index;
		const next = wrapperTargetIndex(segment, index + 1, base);
		if (next <= index) return -1;
		index = next;
		hops += 1;
	}
	return -1;
}

/**
 * Strip leading environment assignments and wrappers from one segment.
 *
 * @param segment - token list of one segment.
 * @param depth - wrapper depth guard (defaults to 0).
 * @returns { kind, token, args } or undefined.
 */
export function commandOfSegment(segment, depth = 0) {
	if (!Array.isArray(segment) || depth > MAX_WRAPPER_DEPTH) return undefined;
	const index = executableIndexOf(segment, { lookup: false, maxDepth: MAX_WRAPPER_DEPTH - depth });
	if (index < 0) return undefined;
	const token = segment[index];
	if (/^(?:python|python3|py)(?:\.exe)?$/u.test(baseName(token).toLowerCase())) {
		return { kind: "python", token, args: segment.slice(index + 1) };
	}
	return { kind: "executable", token, args: segment.slice(index + 1) };
}

/**
 * Report whether a command segment is a read-only probe.
 *
 * @param command - commandOfSegment() result.
 * @returns whether the segment only reads version/help/metadata.
 */
export function isReadOnlySegment(command) {
	return isReadOnlySegmentInternal(command, 0);
}

/** Report whether curl/wget arguments write, upload or send data instead of a plain GET. */
function downloadOrUpload(args) {
	for (const arg of args) {
		const lower = arg.toLowerCase();
		if (lower.startsWith("--")) {
			const name = lower.includes("=") ? lower.slice(0, lower.indexOf("=")) : lower;
			if (["--output", "--remote-name", "--remote-name-all", "--upload-file", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii", "--form", "--form-string", "--request", "--json", "--output-document"].includes(name)) return true;
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1 && /[oOTdFX]/u.test(arg.slice(1))) return true;
	}
	return false;
}

/** Depth-aware implementation of isReadOnlySegment(). */
function isReadOnlySegmentInternal(command, depth) {
	if (command === undefined) return true;
	const args = command.args ?? [];
	const joined = args.join(" ");
	const spaced = " " + joined + " ";
	const writes = WRITE_TOKENS.test(spaced);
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
	if (name === "docker") return isDockerReadOnly(parseDockerCommand(args));
	if (name === "curl" || name === "wget") return !downloadOrUpload(args);
	if (name === "git") return ["status", "log", "diff", "--version"].includes(args[0]?.toLowerCase() ?? "");
	// which/where only look the executable up; they never run it.
	if (LOOKUP_WRAPPERS.has(name)) return true;
	if (SHELL_BINARIES.has(name)) {
		if (depth >= MAX_NESTING_DEPTH) return false;
		const script = shellScriptOf(name, args);
		if (script === null) return false;
		const inner = analyzeInternal(script, depth + 1);
		return inner.kind === "probe" || inner.kind === "unrelated";
	}
	// Write/target arguments always win over help/version flags; a query or
	// help flag is only a probe when nothing writes or transforms data.
	if (writes) return false;
	if (args.some((arg) => READONLY_FLAGS.test(arg))) return true;
	// Vector/raster query binaries (gdalinfo, ogrinfo, projinfo) and
	// qgis_process list/help, pdal info, mapserv -v are query tools unless the
	// arguments plainly write or transform data.
	if (QUERY_BINARIES.has(name)) {
		if (name === "qgis_process") return /^(?:(?:list|help|plugins)(?:\s+.*)?|--version)?$/iu.test(joined.trim());
		if (name === "pdal") return /^info\b/iu.test(joined.trim());
		if (name === "mapserv") return /^-v\b|--version/iu.test(joined.trim());
		return true;
	}
	return false;
}

/**
 * Global docker options that consume a following value.
 */
const DOCKER_GLOBAL_VALUE_OPTIONS = new Set(["-H", "--host", "--context", "--config", "-c", "--log-level", "--tlscacert", "--tlscert", "--tlskey"]);

/** Docker command groups that wrap a nested subcommand. */
const DOCKER_GROUPS = new Set(["container", "image", "system", "compose", "volume", "network", "builder", "buildx", "manifest", "secret", "config", "node", "service", "stack", "plugin"]);

/** Nested options that consume a following value when locating the nested subcommand. */
const DOCKER_GROUP_VALUE_OPTIONS = {
	compose: new Set(["-f", "--file", "-p", "--project-name", "--project-directory", "--profile", "--env-file", "--ansi", "--progress"]),
	container: new Set(["--format", "--filter"]),
	image: new Set(["--format", "--filter"]),
	system: new Set(["--format", "--filter"])
};

/** Docker subcommands that only inspect state. */
const DOCKER_READONLY_SUBCOMMANDS = new Set(["images", "ps", "info", "version", "--version", "-v", "--help", "-h", "inspect", "logs", "search", "history", "events", "stats", "top", "port", "diff", "df"]);

/** Nested docker subcommands that only inspect state. */
const DOCKER_GROUP_READONLY = {
	container: new Set(["ls", "list", "ps", "inspect", "logs", "top", "stats", "port", "diff"]),
	image: new Set(["ls", "list", "inspect", "history"]),
	system: new Set(["df", "info", "events"]),
	compose: new Set(["ps", "config", "ls", "images", "top", "logs", "version"]),
	volume: new Set(["ls", "list", "inspect"]),
	network: new Set(["ls", "list", "inspect"]),
	builder: new Set(["ls", "inspect"]),
	buildx: new Set(["ls", "inspect", "version"]),
	manifest: new Set(["inspect", "ls"]),
	config: new Set(["ls", "inspect"]),
	secret: new Set(["ls", "inspect"]),
	node: new Set(["ls", "ps", "inspect"]),
	service: new Set(["ls", "ps", "inspect"]),
	stack: new Set(["ls", "ps"]),
	plugin: new Set(["ls", "list", "inspect"])
};

/** Options consuming a value for docker run/create. */
const DOCKER_RUN_VALUE_OPTIONS = new Set(["-v", "--volume", "-p", "--publish", "--name", "-e", "--env", "--env-file", "-w", "--workdir", "-u", "--user", "--mount", "--network", "--net", "--entrypoint", "--platform", "--restart", "-l", "--label", "-m", "--memory", "--cpus", "--gpus", "--device", "--add-host", "-h", "--hostname", "--log-driver", "--log-opt", "--ulimit", "--cap-add", "--cap-drop", "--security-opt", "--shm-size", "--tmpfs", "--pid", "--ipc", "--volumes-from", "--link", "--expose", "--dns", "--dns-search", "--dns-opt", "--group-add", "--label-file", "--cidfile", "--stop-signal", "--stop-timeout", "--health-cmd", "--health-interval", "--health-retries", "--health-timeout", "--health-start-period", "--ip", "--mac-address", "--network-alias", "--cgroup-parent", "--cpuset-cpus", "--cpuset-mems", "--pids-limit", "--oom-score-adj", "--storage-opt", "--sysctl", "--runtime", "--isolation", "--userns", "--uts", "--volume-driver", "--domainname", "-a", "--attach", "--detach-keys", "--pull", "--device-cgroup-rule", "--blkio-weight", "--cpu-shares", "--cpu-period", "--cpu-quota", "--memory-swap", "--memory-reservation", "--rootfs", "--init-path"]);

/** Options consuming a value for docker exec. */
const DOCKER_EXEC_VALUE_OPTIONS = new Set(["-u", "--user", "-e", "--env", "--env-file", "-w", "--workdir", "--detach-keys"]);

/** Options consuming a value for docker compose run/exec. */
const DOCKER_COMPOSE_VALUE_OPTIONS = new Set(["-e", "--env", "--env-file", "-l", "--label", "-p", "--publish", "-v", "--volume", "-w", "--workdir", "-u", "--user", "--name", "--entrypoint", "--cap-add", "--cap-drop"]);

/** Skip docker options up to the next positional token. */
function skipDockerOptions(args, start, valueOptions) {
	let index = start;
	while (index < args.length && args[index].startsWith("-") && args[index] !== "-") {
		const token = args[index];
		if (token === "--") return index + 1;
		const name = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
		index += valueOptions.has(name) && !token.includes("=") ? 2 : 1;
	}
	return index;
}

/**
 * Parse a docker invocation into { group, sub, nested, args }.
 *
 * Parses docker [global options] [container|image|system|compose ...] <sub> so
 * "docker container run ..." is never mistaken for a read-only command.
 *
 * @param args - tokens after the docker executable.
 * @returns the parsed command shape.
 */
function parseDockerCommand(args) {
	let index = 0;
	while (index < args.length) {
		const token = args[index];
		if (token.startsWith("-") && token !== "-") {
			if (token === "--version" || token === "-v" || token === "--help" || token === "-h") return { group: null, sub: token.toLowerCase(), nested: null, args: args.slice(index + 1) };
			index += DOCKER_GLOBAL_VALUE_OPTIONS.has(token) ? 2 : 1;
			continue;
		}
		break;
	}
	if (index >= args.length) return { group: null, sub: "", nested: null, args: [] };
	const head = args[index].toLowerCase();
	if (DOCKER_GROUPS.has(head)) {
		const nestedIndex = skipDockerOptions(args, index + 1, DOCKER_GROUP_VALUE_OPTIONS[head] ?? new Set());
		const nested = (args[nestedIndex] ?? "").toLowerCase();
		return { group: head, sub: head, nested: nested.length > 0 ? nested : null, args: args.slice(nestedIndex + 1) };
	}
	return { group: null, sub: head, nested: null, args: args.slice(index + 1) };
}

/** Report whether a parsed docker invocation only reads state. */
function isDockerReadOnly(parsed) {
	if (parsed.group !== null) {
		const readonly = DOCKER_GROUP_READONLY[parsed.group];
		return readonly !== undefined && parsed.nested !== null && readonly.has(parsed.nested);
	}
	return DOCKER_READONLY_SUBCOMMANDS.has(parsed.sub);
}

/**
 * Extract the inline script of a shell invocation (-c, -lc, /c, -Command).
 *
 * @param name - lowercase executable name.
 * @param args - tokens after the executable.
 * @returns the script text, or null when there is no inline script.
 */
function shellScriptOf(name, args) {
	for (let index = 0; index < args.length; index += 1) {
		const token = args[index];
		const lower = token.toLowerCase();
		if (name === "cmd") {
			if (lower === "/c" || lower === "/k") return args.slice(index + 1).join(" ") || null;
			continue;
		}
		if (lower === "-c" || lower === "-command" || lower === "--command" || (token.startsWith("-") && token.length > 2 && /^-[a-z]*c$/u.test(lower))) return args.slice(index + 1).join(" ") || null;
		if ((name === "powershell" || name === "pwsh") && (lower === "-encodedcommand" || lower === "-e" || lower === "-ec")) return null;
	}
	return null;
}

/**
 * Resolve the libraries owning a docker image reference.
 *
 * @param token - image token, possibly with a tag or digest.
 * @returns library ids, empty when the image is not a known GIS image.
 */
function imageLibraries(token) {
	const raw = String(token ?? "").toLowerCase();
	const withoutDigest = raw.split("@")[0];
	const slash = withoutDigest.lastIndexOf("/");
	const colon = withoutDigest.indexOf(":", slash + 1);
	const repo = colon === -1 ? withoutDigest : withoutDigest.slice(0, colon);
	if (IMAGE_OWNERS.has(repo)) return IMAGE_OWNERS.get(repo);
	if (IMAGE_OWNERS.has(withoutDigest)) return IMAGE_OWNERS.get(withoutDigest);
	if (repo.includes("/")) {
		const owners = librariesOfBinary(repo.split("/").pop());
		if (owners.length > 0) return owners;
	}
	return [];
}

/**
 * Collect GIS targets invoked from a docker run/create/exec/compose command.
 *
 * @param args - tokens after the docker executable.
 * @param report - callback receiving { name, path, library }.
 * @param depth - nesting depth for recursive shell inspection.
 */
function dockerGisTargets(args, report, depth) {
	const parsed = parseDockerCommand(args);
	if (isDockerReadOnly(parsed)) return;
	const reportImage = (token) => {
		for (const library of imageLibraries(token)) {
			const base = String(token).toLowerCase().split("@")[0].replace(/:[^/:]*$/u, "").split("/").pop();
			report({ name: base || String(token).toLowerCase(), path: null, library });
		}
	};
	const reportCommandTokens = (commandTokens) => {
		if (commandTokens.length === 0 || commandTokens[0].startsWith("-")) return;
		const index = executableIndexOf(commandTokens, { lookup: true });
		if (index < 0) return;
		const token = commandTokens[index];
		const base = classifyExecutable(token).name;
		if (SHELL_BINARIES.has(base)) {
			if (depth >= MAX_NESTING_DEPTH) return;
			const script = shellScriptOf(base, commandTokens.slice(index + 1));
			if (script !== null) for (const entry of findGisBinariesInternal(script, depth + 1)) report(entry);
			return;
		}
		if (SHARED_RUNTIMES.has(base)) return;
		const info = classifyExecutable(token);
		if (info.libraries.length > 0) report({ name: info.name, path: info.path, library: info.library });
	};
	const runLike = (parsed.group === null && (parsed.sub === "run" || parsed.sub === "create")) || (parsed.group === "container" && (parsed.nested === "run" || parsed.nested === "create"));
	const execLike = (parsed.group === null && parsed.sub === "exec") || (parsed.group === "container" && parsed.nested === "exec");
	if (runLike) {
		const imageIndex = skipDockerOptions(parsed.args, 0, DOCKER_RUN_VALUE_OPTIONS);
		if (imageIndex < parsed.args.length) {
			reportImage(parsed.args[imageIndex]);
			reportCommandTokens(parsed.args.slice(imageIndex + 1));
		}
		return;
	}
	if (execLike) {
		const containerIndex = skipDockerOptions(parsed.args, 0, DOCKER_EXEC_VALUE_OPTIONS);
		reportCommandTokens(parsed.args.slice(containerIndex + 1));
		return;
	}
	if (parsed.group === "compose" && (parsed.nested === "run" || parsed.nested === "exec")) {
		const serviceIndex = skipDockerOptions(parsed.args, 0, DOCKER_COMPOSE_VALUE_OPTIONS);
		reportCommandTokens(parsed.args.slice(serviceIndex + 1));
	}
}

/**
 * Find the GIS binaries invoked in executable position by one command text.
 *
 * Only the executable position of each segment counts (after environment
 * assignments and wrappers), plus nested shell scripts, docker run/exec
 * images and commands. Ordinary arguments, redirect targets and words inside
 * text ("dotnet build", "java -jar app.jar", "grep grass notes.txt",
 * echo "gdalwarp a b", node -e "...") are not GIS binaries.
 *
 * @param text - command text.
 * @returns the referenced { name, path, library } entries, in order.
 */
export function findGisBinaries(text) {
	return findGisBinariesInternal(String(text ?? ""), 0);
}

/** Depth-aware implementation of findGisBinaries(). */
function findGisBinariesInternal(text, depth) {
	const found = [];
	const seen = new Set();
	const report = (entry) => {
		if (typeof entry.library !== "string" || seen.has(entry.name)) return;
		seen.add(entry.name);
		found.push(entry);
	};
	const { segments } = tokenizeCommand(text);
	for (const segment of segments) collectSegmentGisBinaries(segment, depth, report);
	return found;
}

/** Report the GIS binary invoked by one tokenized segment, if any. */
function collectSegmentGisBinaries(segment, depth, report) {
	const index = executableIndexOf(segment, { lookup: true });
	if (index < 0) return;
	const token = segment[index];
	const info = classifyExecutable(token);
	const base = info.name;
	const args = segment.slice(index + 1);
	if (SHELL_BINARIES.has(base)) {
		if (depth >= MAX_NESTING_DEPTH) return;
		const script = shellScriptOf(base, args);
		if (script !== null) for (const entry of findGisBinariesInternal(script, depth + 1)) report(entry);
		return;
	}
	if (base === "docker") {
		if (depth >= MAX_NESTING_DEPTH) return;
		dockerGisTargets(args, report, depth + 1);
		return;
	}
	if (SHARED_RUNTIMES.has(base)) return;
	if (info.libraries.length > 0) report({ name: info.name, path: info.path, library: info.library });
}

/** GIS binaries invoked by one tokenized segment. */
function segmentGisBinaries(segment, depth) {
	const found = [];
	collectSegmentGisBinaries(segment, depth, (entry) => {
		if (typeof entry.library === "string" && !found.some((existing) => existing.name === entry.name)) found.push(entry);
	});
	return found;
}

/**
 * Inspect one command text and classify it as read-only, unrelated, or GIS operation.
 *
 * @param text - the command line or script.
 * @returns { kind: "probe" | "unrelated" | "gis", libraries, binaries, write }.
 */
export function analyzeCommandText(text) {
	return analyzeInternal(String(text ?? ""), 0);
}

/** Depth-aware implementation of analyzeCommandText(). */
function analyzeInternal(source, depth) {
	if (source.trim().length === 0) return { kind: "unrelated", libraries: [], binaries: [], write: false };
	const { segments } = tokenizeCommand(source);
	const binaries = findGisBinariesInternal(source, depth);
	const libraries = [...new Set(binaries.map((binary) => binary.library).filter((library) => typeof library === "string"))];
	const pythonImport = PYTHON_IMPORT_TEST.test(source);
	const spatialSql = SPATIAL_SQL.test(source);
	const install = /\b(?:npm|pnpm|yarn)\s+(?:install|add|i)\b|\b(?:pip|pip3|conda|mamba)\s+install\b|\bdotnet\s+add\s+package\b|\bmvn\s+.*(?:dependency|install)\b|\bapt(?:-get)?\s+install\b|\bbrew\s+install\b|\bingest/iu.test(source) && GIS_PACKAGE.test(source);
	const write = WRITE_TOKENS.test(" " + source + " ") || /\b(?:rm|mv|cp|mkdir|tar|unzip|curl\s+-o|wget\s+-O)\b/iu.test(source) || /(?:>|>>)\s*\S/u.test(source);
	const segmentInfos = segments.map((segment) => {
		const command = commandOfSegment(segment);
		return { readonly: isReadOnlySegmentInternal(command, depth), binaries: segmentGisBinaries(segment, depth) };
	});
	const allReadOnly = segmentInfos.length > 0 && segmentInfos.every((info) => info.readonly);
	if (allReadOnly && !pythonImport && !spatialSql && !install) return { kind: "probe", libraries, binaries, write: false };
	// A read-only GIS probe mixed with harmless unrelated commands ("echo done")
	// still counts as a probe; any writing/transforming GIS segment keeps it a
	// GIS operation.
	const gisSegments = segmentInfos.filter((info) => info.binaries.length > 0);
	if (gisSegments.length > 0 && gisSegments.every((info) => info.readonly) && !pythonImport && !spatialSql && !install) return { kind: "probe", libraries, binaries, write: false };
	// SQL clients (psql/spatialite/duckdb/sqlite3) are only GIS operations when the
	// statement itself is spatial; a plain SELECT 1 or psql --version is not.
	const sqlClientBinaries = binaries.filter((binary) => !SQL_CLIENTS.has(binary.name));
	if (libraries.length > 0 && (sqlClientBinaries.length > 0 || spatialSql)) return { kind: "gis", libraries, binaries, write: true };
	if (pythonImport) {
		const modules = [...source.matchAll(PYTHON_IMPORT_ALL)].map((match) => match[1]);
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
	if (analysis.kind === "probe" || analysis.kind === "unrelated") {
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
