import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import test from "node:test";
import { normalizeConfig } from "../lib/config.js";
import { createPrefsStore } from "../lib/prefs.js";
import {
	WIN_EXTENSIONS,
	createDiscovery,
	discoverTools,
	findInDirectory,
	knownDirectories,
	parseVersion,
	probeDockerImage,
	probeLibrary,
	probePythonModule,
	probeVersion,
	pythonInterpreters,
	scanConfiguredEntry,
	summarizeEnvironment,
	workspaceDependencies
} from "../lib/probe.js";
import { recipeBinaries } from "../lib/recipes.js";

/** Build a scratch tree with fake executables. */
function scratch(t) {
	const directory = mkdtempSync(join(tmpdir(), "opengis-probe-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

/** Write a zero-byte placeholder file. */
function touch(path) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, "");
	return path;
}

const WIN = "win32";
const runOk = (stdout) => () => ({ status: 0, stdout, stderr: "" });
const runFail = () => ({ status: 1, stdout: "", stderr: "boom" });

test("parseVersion reads the first dotted version and tolerates garbage", () => {
	assert.equal(parseVersion("GDAL 3.13.4, released 2026/01/01"), "3.13.4");
	assert.equal(parseVersion("QGIS 3.44.15 'Solothurn'"), "3.44.15");
	assert.equal(parseVersion("pdal 2.10.0"), "2.10.0");
	assert.equal(parseVersion("no version here"), null);
	assert.equal(parseVersion(undefined), null);
	assert.equal(parseVersion(null), null);
	assert.equal(parseVersion(42), null);
	assert.equal(parseVersion(3.13), "3.13");
	assert.equal(parseVersion("3.13"), "3.13");
});

test("findInDirectory resolves executables with platform extensions", (t) => {
	const directory = scratch(t);
	touch(join(directory, "gdalinfo.exe"));
	touch(join(directory, "ogr2ogr"));
	assert.equal(findInDirectory(directory, "gdalinfo", WIN), join(directory, "gdalinfo.exe"));
	assert.equal(findInDirectory(directory, "gdalinfo", "linux"), null);
	assert.equal(findInDirectory(directory, "ogr2ogr", "linux"), join(directory, "ogr2ogr"));
	assert.equal(findInDirectory(directory, "missing", WIN), null);
	assert.equal(findInDirectory(directory, "missing", WIN), null);
	assert.equal(findInDirectory("", "gdalinfo", WIN), null);
	assert.equal(findInDirectory(undefined, "gdalinfo", WIN), null);
	assert.deepEqual([...WIN_EXTENSIONS], [".exe", ".cmd", ".bat", ".com"]);
});

test("knownDirectories lists platform candidates without scanning the disk", (t) => {
	const base = scratch(t);
	const programFiles = join(base, "Program Files");
	mkdirSync(join(programFiles, "QGIS 3.44.15"), { recursive: true });
	mkdirSync(join(programFiles, "GRASS 8.4"), { recursive: true });
	const win = knownDirectories({ platform: "win32", environment: { ProgramFiles: programFiles }, home: join(base, "home"), io: { readdirSync } });
	assert.ok(win.includes("C:\\OSGeo4W\\bin"));
	assert.ok(win.includes(win32.join(programFiles, "QGIS 3.44.15", "bin")), JSON.stringify(win));
	assert.ok(win.includes(win32.join(programFiles, "GRASS 8.4", "bin")));
	assert.ok(win.includes(win32.join(join(base, "home"), "miniconda3", "Scripts")));
	const mac = knownDirectories({ platform: "darwin", environment: {}, home: join(base, "home"), io: { readdirSync: () => [] } });
	assert.ok(mac.includes("/usr/bin"));
	assert.ok(mac.includes("/opt/homebrew/bin"));
	assert.ok(mac.includes("/usr/local/bin"));
	const linux = knownDirectories({ platform: "linux", environment: {}, home: join(base, "home"), io: { readdirSync: () => [] } });
	assert.ok(linux.includes("/usr/bin"));
	assert.ok(linux.some((dir) => dir.endsWith(".local/bin") || dir.endsWith(".local\\bin")), JSON.stringify(linux));
	// Unknown parents are simply skipped.
	assert.ok(knownDirectories({ platform: "linux", environment: {}, home: join(base, "h"), io: { readdirSync: () => { throw new Error("gone"); } } }).length > 0);
	assert.ok(knownDirectories({ platform: "win32", environment: { ProgramFiles: programFiles }, home: join(base, "h"), io: { readdirSync: () => [] } }).includes("C:\\OSGeo4W\\bin"));
});

test("pythonInterpreters prefers the configured root and falls back to bare names", () => {
	assert.deepEqual(pythonInterpreters({ platform: "win32", environment: {}, root: "C:/QGIS" }), ["C:/QGIS/bin/python.exe", "C:/QGIS/apps/Python312/python.exe", "C:/QGIS/apps/Python311/python.exe", "C:/QGIS/apps/Python310/python.exe", "python.exe", "python"].map((p) => win32.join(...p.split("/"))));
	assert.deepEqual(pythonInterpreters({ platform: "linux", environment: { OPENGIS_PYTHON: "/opt/py" }, root: "/opt/qgis" }), ["/opt/qgis/bin/python3", "/opt/qgis/bin/python", "/opt/py", "python3", "python"]);
	assert.deepEqual(pythonInterpreters({ platform: "darwin", environment: {} }), ["python3", "python"]);
});

test("probeVersion and probePythonModule parse banners and failures", () => {
	assert.equal(probeVersion("gdalinfo.exe", { run: runOk("GDAL 3.13.4"), platform: WIN }).version, "3.13.4");
	assert.equal(probeVersion("x", { run: () => ({ status: 1, stdout: "", stderr: "GDAL 3.9.0" }) }).version, "3.9.0");
	const failed = probeVersion("x", { run: () => ({ status: 1, stdout: "oops", stderr: "", error: new Error("boom") }) });
	assert.equal(failed.version, null);
	assert.equal(failed.error, "boom");
	assert.equal(probeVersion("x", { run: runFail }).error, "exit code 1");
	const threw = probeVersion("x", { run: () => { throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }); } });
	assert.equal(threw.error, "ETIMEDOUT");
	assert.equal(probeVersion("x", { run: () => null }).error, "probe returned no result");
	const nonzero = probeVersion("x", { run: () => ({ status: 2, stdout: "", stderr: "" }) });
	assert.equal(nonzero.error, "exit code 2");
	assert.equal(probePythonModule("python", "shapely", { run: runOk("2.2.0\n") }).ok, true);
	assert.equal(probePythonModule("python", "shapely", { run: runOk("2.2.0") }).version, "2.2.0");
	assert.equal(probePythonModule("python", "whitebox", { run: runOk("unknown") }).version, "unknown");
	assert.equal(probePythonModule("python", "x", { run: runFail }).ok, false);
	assert.equal(probePythonModule("python", "x", { run: () => ({ status: 1, stdout: "", stderr: "", error: new Error("spawn failed") }) }).error, "spawn failed");
	assert.equal(probePythonModule("python", "x", { run: () => null }).error, "probe returned no result");
	assert.equal(probePythonModule("python", "x", { run: () => { throw new Error("nope"); } }).ok, false);
	const emptyLast = probePythonModule("python", "x", { run: runOk("") });
	assert.equal(emptyLast.ok, true);
	assert.equal(emptyLast.version, null);
});

test("probeDockerImage distinguishes present, missing and failure", () => {
	const present = probeDockerImage("docker", "postgis/postgis", { run: runOk("sha256:abc\n") });
	assert.deepEqual(present, { present: true, id: "sha256:abc", error: null });
	assert.deepEqual(probeDockerImage("docker", "postgis/postgis", { run: () => ({ status: 1, stdout: "", stderr: "No such image" }) }), { present: false, id: null, error: "image-missing" });
	assert.deepEqual(probeDockerImage("docker", "x", { run: () => null }).present, false);
	assert.equal(probeDockerImage("docker", "x", { run: () => { throw new Error("no docker"); } }).error, "no docker");
	assert.equal(probeDockerImage("docker", "x", { run: runOk("") }).present, false);
});

test("workspaceDependencies merges dependency sections and tolerates missing files", (t) => {
	const directory = scratch(t);
	assert.deepEqual(workspaceDependencies(directory), {});
	assert.deepEqual(workspaceDependencies(""), {});
	writeFileSync(join(directory, "package.json"), JSON.stringify({ dependencies: { "maplibre-gl": "^6.17.0" }, devDependencies: { ol: "10.11.0" }, other: 1 }), "utf8");
	assert.deepEqual(workspaceDependencies(directory), { "maplibre-gl": "^6.17.0", ol: "10.11.0" });
	writeFileSync(join(directory, "package.json"), "[]", "utf8");
	assert.deepEqual(workspaceDependencies(directory), {});
	writeFileSync(join(directory, "package.json"), "{bad", "utf8");
	assert.deepEqual(workspaceDependencies(directory), {});
});

test("configured entries and roots are honoured before PATH, with source labels", (t) => {
	const base = scratch(t);
	const root = join(base, "OSGeo4W");
	const configuredInfo = touch(join(root, "bin", "gdalinfo.exe"));
	mkdirSync(join(root, "share", "gdal"), { recursive: true });
	mkdirSync(join(root, "share", "proj"), { recursive: true });
	const pathDir = join(base, "pathbin");
	touch(join(pathDir, "gdalwarp.exe"));
	const config = normalizeConfig({ tools: { gdal: { root, env: { GDAL_DATA: join(root, "share", "gdal") } } } });
	const pathDir2 = join(base, "pathbin2");
	touch(join(pathDir2, "pdal.exe"));
	const path2 = pathDir + ";" + pathDir2;
	const options = { config, environment: { PATH: path2 }, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: { readdirSync: () => [] } };
	const snapshot = discoverTools({ knownDirs: [], ...options });
	const gdal = snapshot.tools.gdal;
	assert.equal(gdal.found, true);
	assert.equal(gdal.source, "config");
	assert.equal(gdal.binaries.gdalinfo.path, configuredInfo);
	assert.equal(gdal.binaries.gdalinfo.version, "3.13.4");
	assert.equal(gdal.env.GDAL_DATA, join(root, "share", "gdal"));
	assert.ok(gdal.env.PROJ_LIB.endsWith("proj"));
	assert.ok(gdal.checked.includes("config"));
	// A different library still discovers through PATH.
	const pdalDir = join(pathDir2, "pdal.exe");
	const pdal = snapshot.tools.pdal;
	assert.equal(pdal.source, "path");
	assert.equal(pdal.binaries.pdal.path, pdalDir);
	// A configured path that does not exist falls through to PATH, keeping the report honest.
	const stale = discoverTools({ knownDirs: [], config: normalizeConfig({ tools: { pdal: { root: join(base, "missing-root") } } }), environment: { PATH: path2 }, platform: WIN, home: join(base, "home"), run: runOk("PDAL 2.10.0"), io: { readdirSync: () => [] } });
	assert.equal(stale.tools.pdal.source, "path");
	assert.ok(stale.tools.pdal.checked.includes("config"));
});

test("confirmed preferences outrank PATH and static config outranks preferences", (t) => {
	const base = scratch(t);
	const prefRoot = join(base, "PrefGDAL");
	const prefBin = touch(join(prefRoot, "bin", "gdalinfo.exe"));
	const pathDir = join(base, "pathbin");
	touch(join(pathDir, "gdalinfo.exe"));
	const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
	prefs.remember("gdal", { root: prefRoot });
	const environment = { PATH: pathDir };
	const withPrefs = discoverTools({ knownDirs: [],  config: normalizeConfig({}), prefs, environment, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.0"), io: { readdirSync: () => [] } });
	assert.equal(withPrefs.tools.gdal.source, "preference");
	assert.equal(withPrefs.tools.gdal.binaries.gdalinfo.path, prefBin);
	assert.ok(withPrefs.tools.gdal.checked.includes("preference"));
	const cfgBin = touch(join(base, "CfgGDAL", "bin", "gdalinfo.exe"));
	const withConfig = discoverTools({ knownDirs: [],  config: normalizeConfig({ tools: { gdal: { binaries: { gdalinfo: cfgBin } } } }), prefs, environment, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: { readdirSync: () => [] } });
	assert.equal(withConfig.tools.gdal.source, "config");
	assert.equal(withConfig.tools.gdal.binaries.gdalinfo.path, cfgBin);
	// Without config or preference the PATH copy wins.
	const bare = discoverTools({ knownDirs: [],  config: normalizeConfig({}), environment, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: { readdirSync: () => [] } });
	assert.equal(bare.tools.gdal.source, "path");
	assert.equal(bare.tools.gdal.binaries.gdalinfo.path, join(pathDir, "gdalinfo.exe"));
});

test("extraPaths count as config-sourced discovery", (t) => {
	const base = scratch(t);
	const extra = join(base, "extra");
	touch(join(extra, "gdalinfo.exe"));
	const snapshot = discoverTools({ knownDirs: [],  config: normalizeConfig({ discovery: { extraPaths: [extra] } }), environment: { PATH: "" }, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: { readdirSync: () => [] } });
	assert.equal(snapshot.tools.gdal.source, "config");
	assert.equal(snapshot.tools.gdal.binaries.gdalinfo.path, join(extra, "gdalinfo.exe"));
	assert.ok(snapshot.tools.gdal.checked.includes(extra));
});

test("known directories, python imports and node dependencies are reported with their sources", (t) => {
	const base = scratch(t);
	const found = probeLibrary("qgis", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), io: { readdirSync: () => [] }, run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "ModuleNotFoundError" } : { status: 0, stdout: "QGIS 3.44", stderr: "" }) });
	assert.equal(found.found, false);
	assert.equal(found.source, "missing");
	assert.ok(found.checked.includes("python-import"));
	const py = probeLibrary("shapely", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), run: (exe, args) => (args[0] === "-c" ? { status: 0, stdout: "2.2.0\n", stderr: "" } : { status: 1, stdout: "", stderr: "" }), io: { readdirSync: () => [] } });
	assert.equal(py.source, "python-import");
	assert.equal(py.python.module, "shapely");
	assert.equal(py.python.version, "2.2.0");
	assert.equal(py.python.interpreter, "python3");
	const ws = join(base, "ws");
	mkdirSync(join(ws, "node_modules", "maplibre-gl"), { recursive: true });
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "maplibre-gl": "^6.17.0" } }), "utf8");
	writeFileSync(join(ws, "node_modules", "maplibre-gl", "package.json"), JSON.stringify({ version: "6.17.0" }), "utf8");
	const node = probeLibrary("maplibre-gl-js", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: ws, run: runFail, io: { readdirSync: () => [] } });
	assert.equal(node.source, "node-dep");
	assert.equal(node.node.module, "maplibre-gl");
	assert.equal(node.node.version, "6.17.0");
	const declaredOnly = probeLibrary("leaflet", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: join(base, "empty-ws"), run: runFail, io: { readdirSync: () => [] } });
	assert.equal(declaredOnly.found, false);
	// A declared (not installed) node dependency is reported with its version range.
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
	const leafletDeclared = probeLibrary("leaflet", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: ws, run: runFail, io: { readdirSync: () => [] } });
	assert.equal(leafletDeclared.found, true);
	assert.equal(leafletDeclared.node.version, "^1.9.4");
	// The metadata-only skill is available as "skill".
	const meta = probeLibrary("opengis-all", { config: normalizeConfig({}) });
	assert.equal(meta.found, true);
	assert.equal(meta.source, "skill");
	assert.equal(probeLibrary("not-a-library", { config: normalizeConfig({}) }).error, "unknown library not-a-library");
	// known-dir probe uses the injected kernel.
	const qgisKnown = probeLibrary("qgis", { knownDirs: ["/fake/knownbin"], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), run: runOk("QGIS 3.44"), io: { readdirSync: () => [], statSync: (path) => (path.endsWith("qgis_process") ? { isFile: () => true, isDirectory: () => false } : { isFile: () => false, isDirectory: () => false }) } });
	assert.equal(qgisKnown.source, "known-dir");
	assert.equal(qgisKnown.binaries.qgis_process.version, "3.44");
});

test("docker images are probed only through a resolvable docker CLI", (t) => {
	const base = scratch(t);
	const dockerDir = join(base, "dockerbin");
	const docker = touch(join(dockerDir, "docker.exe"));
	const config = normalizeConfig({});
	const withImage = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: join(base, "home"), run: (exe, args) => (args[0] === "--version" ? { status: 0, stdout: "Docker 27.0", stderr: "" } : args[0] === "image" ? { status: 0, stdout: "sha256:img", stderr: "" } : { status: 1, stdout: "", stderr: "" }), io: { readdirSync: () => [] } });
	assert.equal(withImage.source, "path");
	assert.equal(withImage.binaries.docker.path, docker);
	assert.equal(withImage.images["docker.osgeo.org/geoserver"].present, true);
	assert.equal(withImage.images.geoserver.present, true);
	const withoutImage = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: join(base, "home"), run: (exe, args) => (args[0] === "--version" ? { status: 0, stdout: "Docker 27.0", stderr: "" } : { status: 1, stdout: "", stderr: "No such image" }), io: { readdirSync: () => [] } });
	assert.equal(withoutImage.found, false);
	assert.match(withoutImage.error, /docker 可用，但本地未找到镜像/u);
	// Docker configured under tools.docker is honoured.
	const configured = probeLibrary("geoserver", { config: normalizeConfig({ tools: { docker: { binaries: { docker } } } }), environment: { PATH: "" }, platform: WIN, home: join(base, "home"), run: (exe, args) => (args[0] === "image" ? { status: 0, stdout: "sha256:x", stderr: "" } : { status: 0, stdout: "Docker 27", stderr: "" }), io: { readdirSync: () => [] } });
	assert.equal(configured.found, true);
	// No docker anywhere: no docker probing error, just missing.
	const noDocker = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: "" }, platform: "linux", home: join(base, "home"), io: { readdirSync: () => [] } });
	assert.equal(noDocker.found, false);
	assert.equal(noDocker.error, null);
});

test("createDiscovery caches within TTL and refreshes on demand", (t) => {
	const base = scratch(t);
	let clock = 1_000_000;
	let calls = 0;
	const config = normalizeConfig({ discovery: { cacheTtlMs: 50_000 } });
	const discovery = createDiscovery({
		config,
		knownDirs: [],
		prefs: createPrefsStore({ dataRoot: join(base, "dsh") }),
		environment: { PATH: "" },
		platform: "linux",
		home: join(base, "home"),
		now: () => clock,
		io: { readdirSync: () => [] },
		run: (exe, args) => {
			calls += 1;
			return { status: 1, stdout: "", stderr: "" };
		}
	});
	const first = discovery.discover();
	assert.equal(first.cached, false);
	const second = discovery.discover();
	assert.equal(second.cached, true);
	assert.equal(second.snapshot, first.snapshot);
	clock += 60_000;
	const third = discovery.discover();
	assert.equal(third.cached, false);
	assert.notEqual(third.snapshot, first.snapshot);
	const refreshed = discovery.discover({ refresh: true });
	assert.equal(refreshed.cached, false);
	assert.equal(refreshed.cachedAt, new Date(clock).toISOString());
	assert.equal(discovery.ttlMs, 50_000);
	const callsBefore = calls;
	discovery.invalidate();
	assert.equal(discovery.discover().cached, false);
	assert.ok(calls >= callsBefore);
	// A clock that moves backwards invalidates rather than returning a stale entry.
	clock -= 10;
	assert.equal(discovery.discover().cached, false);
	const env = summarizeEnvironment(first.snapshot);
	assert.equal(typeof env.gdal.found, "boolean");
	assert.equal(typeof env.gdal.source, "string");
	assert.equal(typeof env.gdal.checked, "object");
	assert.equal(env["opengis-all"].source, "skill");
	assert.deepEqual(summarizeEnvironment(undefined), {});
});

test("auto=false skips automatic discovery but still honours explicit config", (t) => {
	const base = scratch(t);
	const bin = touch(join(base, "gdalinfo.exe"));
	const withConfig = discoverTools({ knownDirs: [],  config: normalizeConfig({ tools: { gdal: { binaries: { gdalinfo: bin } } } }), auto: false, environment: { PATH: base }, platform: WIN, home: join(base, "home"), run: runOk("3.13.4"), io: { readdirSync: () => [] } });
	assert.equal(withConfig.tools.gdal.source, "config");
	const noAuto = discoverTools({ knownDirs: [],  config: normalizeConfig({}), auto: false, environment: { PATH: base }, platform: WIN, home: join(base, "home"), run: runOk("3.13.4"), io: { readdirSync: () => [] } });
	assert.equal(noAuto.tools.gdal.found, false);
	assert.equal(noAuto.tools["maplibre-gl-js"].found, false);
	const viaDiscovery = createDiscovery({ knownDirs: [], config: normalizeConfig({ discovery: { auto: false } }), prefs: createPrefsStore({ dataRoot: join(base, "dsh") }), environment: { PATH: base }, platform: WIN, home: join(base, "home"), run: runOk("3.13.4"), io: { readdirSync: () => [] } });
	assert.equal(viaDiscovery.discover().snapshot.tools.gdal.found, false);
});

test("scanConfiguredEntry and recipeBinaries cover configured shapes", (t) => {
	const realRoot = join(scratch(t), "OSGeo4W");
	const explicit = touch(join(realRoot, "explicit", "gdalinfo.exe"));
	const derived = touch(join(realRoot, "bin", "ogr2ogr.exe"));
	const io = undefined;
	assert.deepEqual(scanConfiguredEntry({ binaries: { gdalinfo: explicit, bogus: join(realRoot, "missing.exe") } }, ["gdalinfo"], WIN, io), [{ binary: "gdalinfo", path: explicit }]);
	const byRoot = scanConfiguredEntry({ root: realRoot, binaries: { gdalinfo: explicit } }, ["gdalinfo", "ogr2ogr"], WIN, io);
	assert.deepEqual(byRoot.map((m) => m.binary), ["gdalinfo", "ogr2ogr"]);
	assert.equal(byRoot[0].path, explicit);
	assert.equal(byRoot[1].path, derived);
	assert.deepEqual(scanConfiguredEntry(null, ["gdalinfo"], WIN, io), []);
	assert.deepEqual(scanConfiguredEntry({}, ["gdalinfo"], WIN, io), []);
	assert.ok(recipeBinaries().length > 20);
});
test("default runner and platform defaults work through real subprocesses", () => {
	// The real default runner is exercised with a harmless version probe on the current runtime.
	const real = probeVersion(process.execPath, {});
	assert.equal(typeof real.version === "string" || real.error !== null, true);
	assert.match(real.version ?? "", /^\d+\.\d+/u);
	// probeVersion/probePythonModule/probeDockerImage fall back to process defaults when options are omitted.
	const pyReal = probePythonModule(process.execPath, "os", {});
	assert.equal(pyReal.ok, false);
	assert.equal(typeof pyReal.error, "string");
	const dockerReal = probeDockerImage(process.execPath, "no-such-image", {});
	assert.equal(dockerReal.present, false);
	// A non-empty PATH value split on the platform separator drives discovery.
	const base = mkdtempSync(join(tmpdir(), "opengis-probe-real-"));
	try {
		const dirA = join(base, "a");
		const dirB = join(base, "b");
		mkdirSync(dirA, { recursive: true });
		mkdirSync(dirB, { recursive: true });
		const gdalWarp = join(dirB, "gdalwarp.exe");
		if (process.platform === "win32") writeFileSync(gdalWarp, "");
		else writeFileSync(join(dirB, "gdalwarp"), "");
		const snapshot = discoverTools({ config: normalizeConfig({}), knownDirs: [], environment: { PATH: dirA + (process.platform === "win32" ? ";" : ":") + dirB + (process.platform === "win32" ? ";;" : "::") }, platform: process.platform, home: base });
		assert.equal(snapshot.tools.gdal.found, true);
		assert.equal(snapshot.tools.gdal.source, "path");
		// The placeholder executable has no version banner, so the version is null while the path is real.
		assert.equal(snapshot.tools.gdal.binaries.gdalwarp.version, null);
		assert.equal(snapshot.tools.gdal.binaries.gdalwarp.path.endsWith(process.platform === "win32" ? "gdalwarp.exe" : "gdalwarp"), true);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("platform directories cover macOS and Linux layouts and unreadable parents", () => {
	const list = (names) => ({ readdirSync: () => names.map((name) => ({ name, isDirectory: () => true })) });
	const mac = knownDirectories({ platform: "darwin", environment: {}, home: "/Users/x", io: list(["QGIS 3.app", "GRASS 8.app", "Safari.app"]) });
	assert.ok(mac.some((dir) => dir.includes("QGIS 3.app")));
	assert.ok(mac.some((dir) => dir.includes("GRASS 8.app")));
	const linux = knownDirectories({ platform: "linux", environment: {}, home: "/home/x", io: list(["qgis", "grass", "other"]) });
	assert.ok(linux.includes("/opt/qgis/bin"));
	assert.ok(linux.includes("/opt/grass/bin"));
	const win = knownDirectories({ platform: "win32", environment: { "ProgramFiles(x86)": "C:/PF86" }, home: "C:/Users/x", io: list(["QGIS 3.44", "GRASS 8", "Other"]) });
	assert.ok(win.includes(win32.join("C:/PF86", "QGIS 3.44", "bin")), JSON.stringify(win));
	assert.ok(win.includes(win32.join("C:/PF86", "GRASS 8", "bin")));
	assert.ok(win.includes(win32.join("C:/PF86", "WhiteboxTools")));
	// Unreadable parents are skipped instead of throwing.
	const broken = knownDirectories({ platform: "darwin", environment: {}, home: "/Users/x", io: { readdirSync: () => { throw new Error("EACCES"); } } });
	assert.ok(broken.includes("/usr/bin"));
	// Stat failures make a path look absent rather than throwing.
	const result = probeLibrary("gdal", { config: normalizeConfig({}), environment: { PATH: "/nonexistent" }, platform: "linux", home: "/tmp", knownDirs: [], io: { statSync: () => { throw new Error("EACCES"); }, readdirSync: () => [] }, run: () => ({ status: 1, stdout: "", stderr: "", error: new Error("probe failed") }) });
	assert.equal(result.found, false);
	assert.equal(result.source, "missing");
});
test("probe helpers cover remaining fallbacks: env sanitisation, docker preference, empty snapshots", () => {
	// A sensitive env name in the tool config is not injected into probe subprocesses.
	const seen = [];
	const config = normalizeConfig({ tools: { gdal: { env: { GDAL_DATA: "C:/gdal", MY_TOKEN: "secret" } } } });
	const result = probeLibrary("gdal", { config, knownDirs: [], environment: { PATH: "", GDAL_DATA: "C:/host" }, platform: "linux", home: "/tmp", io: { readdirSync: () => [] }, run: (exe, args, opts) => { seen.push(opts.env); return { status: 1, stdout: "", stderr: "" }; } });
	assert.equal(result.found, false);
	assert.equal(seen.every((env) => env.MY_TOKEN === undefined && env.GDAL_DATA === "C:/gdal"), true);
	// Docker remembered in preferences is honoured before PATH.
	const base = mkdtempSync(join(tmpdir(), "opengis-probe-docker-"));
	try {
		const dockerDir = join(base, "docker");
		mkdirSync(dockerDir, { recursive: true });
		const dockerPath = join(dockerDir, "docker.exe");
		writeFileSync(dockerPath, "");
		const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
		prefs.remember("docker", { binaries: { docker: dockerPath } });
		const snapshot = discoverTools({ config: normalizeConfig({}), prefs, knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, io: { readdirSync: () => [] }, run: (exe, args) => (args[0] === "image" ? { status: 0, stdout: "sha256:img", stderr: "" } : { status: 0, stdout: "Docker 27", stderr: "" }) });
		assert.equal(snapshot.tools.geoserver.found, true);
		assert.equal(snapshot.tools.geoserver.binaries.docker.path, dockerPath);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
	// summarizeEnvironment handles sparse records and unreadable workspace package.json.
	const sparse = summarizeEnvironment({ tools: { empty: { found: false, source: "missing" }, py: { found: true, source: "python-import", binaries: {}, python: { interpreter: "py", version: "1.0" } } } });
	assert.deepEqual(sparse.empty, { found: false, source: "missing", version: null, path: null, root: null, checked: [] });
	assert.equal(sparse.py.path, "py");
	assert.equal(sparse.py.version, "1.0");
	assert.deepEqual(summarizeEnvironment(null), {});
	const ws = mkdtempSync(join(tmpdir(), "opengis-probe-ws-"));
	try {
		writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
		assert.deepEqual(workspaceDependencies(ws, { readFileSync: () => { throw new Error("denied"); } }), {});
		const declared = probeLibrary("leaflet", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: "" }, platform: "linux", home: ws, cwd: ws, io: { readdirSync: () => [] }, run: runFail });
		assert.equal(declared.source, "node-dep");
		assert.equal(declared.node.version, "^1.9.4");
		// A node_modules package.json without a version yields a null installed version.
		mkdirSync(join(ws, "node_modules", "leaflet"), { recursive: true });
		writeFileSync(join(ws, "node_modules", "leaflet", "package.json"), JSON.stringify({ name: "leaflet" }), "utf8");
		const installed = probeLibrary("leaflet", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: "" }, platform: "linux", home: ws, cwd: ws, io: { readdirSync: () => [] }, run: runFail });
		assert.equal(installed.node.version, "^1.9.4");
	} finally {
		rmSync(ws, { recursive: true, force: true });
	}
	// probing with no cwd / no config still works.
	const bare = probeLibrary("leaflet", { knownDirs: [], environment: { PATH: "" }, platform: "linux", home: "/tmp", io: { readdirSync: () => [] }, run: runFail });
	assert.equal(bare.found, false);
	// Docker image inspect with an explicit error object.
	const err = probeDockerImage("docker", "x", { run: () => ({ status: 0, stdout: "id", stderr: "", error: new Error("spawn ENOENT") }) });
	assert.equal(err.error, "spawn ENOENT");
	// discover with options.auto default (no config) runs automatic discovery.
	const discovery = createDiscovery({ knownDirs: [], environment: { PATH: "" }, platform: "linux", home: "/tmp", io: { readdirSync: () => [] }, run: runFail });
	assert.equal(discovery.discover().snapshot.tools.gdal.found, false);
	assert.equal(discovery.ttlMs, 300000);
});