import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	PREFS_BACKUP_SUFFIX,
	PREFS_FILE,
	PREFS_PLUGIN_DIR,
	PREFS_SCHEMA_VERSION,
	atomicWriteFile,
	createPrefsStore,
	isSensitiveEnv,
	memoryStore,
	normalizePrefsDocument,
	preferencesPath,
	readPreferencesReadOnly,
	rememberedRuntime,
	rememberedTool,
	resolveDshHome,
	sanitizeEnv
} from "../lib/prefs.js";

function scratch(t) {
	const directory = mkdtempSync(join(tmpdir(), "opengis-prefs-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

test("preferences live under $DSH_HOME/plugin-data/opengis-skill", () => {
	assert.equal(resolveDshHome({ DSH_HOME: "C:/dsh-home" }, "C:/Users/x"), "C:/dsh-home");
	assert.equal(resolveDshHome({ DSH_HOME: "   " }, "C:/Users/x"), join("C:/Users/x", ".dsh"));
	assert.equal(resolveDshHome({}, "C:/Users/x"), join("C:/Users/x", ".dsh"));
	assert.equal(resolveDshHome({ DSH_HOME: "" }, "C:/Users/x"), join("C:/Users/x", ".dsh"));
	const path = preferencesPath({ environment: { DSH_HOME: "C:/dsh-home" } });
	assert.equal(path, join("C:/dsh-home", "plugin-data", PREFS_PLUGIN_DIR, PREFS_FILE));
	assert.equal(preferencesPath({ dataRoot: join("C:", "other") }), join(join("C:", "other"), "plugin-data", "opengis-skill", "preferences.json"));
	assert.equal(PREFS_SCHEMA_VERSION, 2);
	assert.equal(PREFS_BACKUP_SUFFIX, ".bak");
});

test("remembering writes atomically and reads back the normalized document", (t) => {
	const directory = scratch(t);
	const store = createPrefsStore({ dataRoot: directory });
	assert.equal(store.read().tools.gdal, undefined);
	assert.equal(store.lastError, null);
	const result = store.remember("gdal", { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } });
	assert.equal(result.persisted, true);
	assert.equal(result.error, null);
	assert.deepEqual(result.rejected, []);
	assert.ok(existsSync(store.file));
	const doc = JSON.parse(readFileSync(store.file, "utf8"));
	assert.equal(doc.schemaVersion, 2);
	assert.equal(doc.source, "confirmed");
	assert.equal(typeof doc.updatedAt, "string");
	assert.ok(!Number.isNaN(Date.parse(doc.updatedAt)));
	assert.deepEqual(doc.tools.gdal, { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } });
	// Second remember merges into the same entry.
	store.remember("gdal", { root: "D:/OSGeo4W" });
	assert.equal(store.read().tools.gdal.root, "D:/OSGeo4W");
	assert.equal(store.read().tools.gdal.binaries.gdalinfo, "C:/OSGeo4W/bin/gdalinfo.exe");
	// An invalid library id is refused.
	assert.equal(store.remember("", { root: "x" }).persisted, false);
	// Empty entries are a no-op write.
	const empty = store.remember("qgis", {});
	assert.equal(empty.persisted, true);
	assert.equal(store.read().tools.qgis, undefined);
	// Clearing works.
	store.clear();
	assert.deepEqual(store.read().tools, {});
	assert.equal(rememberedTool(store, "gdal"), undefined);
	store.remember("gdal", { root: "C:/OSGeo4W" });
	assert.deepEqual(rememberedTool(store, "gdal"), { root: "C:/OSGeo4W" });
	assert.equal(rememberedTool(undefined, "gdal"), undefined);
});

test("a corrupt preferences file is ignored and backed up", (t) => {
	const directory = scratch(t);
	const store = createPrefsStore({ dataRoot: directory });
	assert.equal(store.remember("gdal", { root: "C:/OSGeo4W" }).persisted, true);
	writeFileSync(store.file, "{broken json", "utf8");
	const doc = store.read();
	assert.deepEqual(doc.tools, {});
	assert.match(store.lastError, /corrupt preferences file backed up/u);
	assert.equal(existsSync(store.file + PREFS_BACKUP_SUFFIX), true);
	assert.equal(readFileSync(store.file + PREFS_BACKUP_SUFFIX, "utf8"), "{broken json");
	// Wrong shape is also backed up.
	writeFileSync(store.file, JSON.stringify({ schemaVersion: 99, tools: {} }), "utf8");
	const second = store.read();
	assert.deepEqual(second.tools, {});
	assert.match(store.lastError, /unsupported shape/u);
});

test("an unwritable preferences path degrades to memory instead of failing", (t) => {
	const directory = scratch(t);
	const io = {
		writeFileSync() {
			throw Object.assign(new Error("access denied"), { code: "EACCES" });
		},
		renameSync() {},
		unlinkSync() {},
		mkdirSync() {}
	};
	const store = createPrefsStore({ dataRoot: join(directory, "ro"), io });
	const result = store.remember("qgis", { root: "C:/QGIS", env: { QT_QPA_PLATFORM: "offscreen" } });
	assert.equal(result.persisted, false);
	assert.match(result.error, /EACCES/u);
	assert.equal(store.read().tools.qgis.root, "C:/QGIS");
	// A second write keeps using the in-memory fallback without touching disk again.
	const again = store.remember("qgis", { root: "D:/QGIS" });
	assert.equal(again.persisted, false);
	assert.equal(store.read().tools.qgis.root, "D:/QGIS");
	const memory = memoryStore({ memory: true });
	assert.equal(memory.read().tools && Object.keys(memory.read().tools).length, 0);
	assert.equal(memory.write({ schemaVersion: 1, tools: { gdal: { root: "x" } } }).persisted, false);
	assert.equal(memory.read().tools.gdal.root, "x");
	const disabled = createPrefsStore({ dataRoot: directory, memory: true });
	assert.equal(disabled.file, undefined);
	assert.equal(disabled.remember("gdal", { root: "C:/OSGeo4W" }).persisted, false);
	assert.equal(disabled.read().tools.gdal.root, "C:/OSGeo4W");
});

test("sensitive environment entries are rejected, never persisted", (t) => {
	const directory = scratch(t);
	assert.equal(isSensitiveEnv("MY_TOKEN", "abc"), true);
	assert.equal(isSensitiveEnv("password", "x"), true);
	assert.equal(isSensitiveEnv("AUTH_FILE", "x"), true);
	assert.equal(isSensitiveEnv("SOME_VAR", "Bearer abc"), true);
	assert.equal(isSensitiveEnv("SOME_VAR", "password=123"), true);
	assert.equal(isSensitiveEnv("GDAL_DATA", "C:/OSGeo4W/share/gdal"), false);
	assert.equal(isSensitiveEnv("PATH", "C:/a;D:/b"), false);
	assert.equal(isSensitiveEnv(1, "x"), true);
	// A safe name only bypasses the name rules; its value is still inspected.
	assert.equal(isSensitiveEnv("PATH", "C:/bin;token=abc"), true);
	assert.equal(isSensitiveEnv("GDAL_DATA", "path;password=123"), true);
	assert.equal(isSensitiveEnv("GDAL_DATA", "C:/OSGeo4W/share/gdal"), false);
	// Names that look like credentials are rejected even with an innocuous value.
	const secretNames = ["OPENAI_KEY", "MY_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "DATABASE_URL", "DSN", "PGPASSWORD", "AWS_SECRET_ACCESS_KEY", "COOKIE_JAR", "CREDENTIALS_PATH", "PRIVATE_KEY", "PUBLIC_KEY", "SOME_TOKEN", "HOCKEY_PASSWORD"];
	for (const name of secretNames) assert.equal(isSensitiveEnv(name, "plain"), true, name);
	// Setup variables stay allowed.
	const safeEnvs = [
		["GDAL_DATA", "C:/OSGeo4W/share/gdal"],
		["PROJ_LIB", "C:/OSGeo4W/share/proj"],
		["PROJ_DATA", "C:/OSGeo4W/share/proj"],
		["PYTHONPATH", "C:/libs;C:/more"],
		["QT_QPA_PLATFORM", "offscreen"],
		["GRASS_ADDON_BASE", "C:/GRASS/addons"],
		["QGIS_PREFIX_PATH", "C:/QGIS"],
		["JAVA_HOME", "C:/Program Files/Java/jdk-17"],
		["DOTNET_ROOT", "C:/Program Files/dotnet"],
		["QGIS_PREFIX_PATH", "C:/QGIS"],
		["QT_PLUGIN_PATH", "C:/QGIS/plugins"],
		["PATH", "C:/OSGeo4W/bin;C:/Windows/System32"],
		["NODE_ENV", "development"],
		["KEYBOARD_LAYOUT", "us"],
		["MONKEY_MODE", "on"],
		["AUTHOR_NAME", "x"]
	];
	for (const [name, value] of safeEnvs) assert.equal(isSensitiveEnv(name, value), false, name + "=" + value);
	// Credential-looking values are rejected regardless of the variable name.
	const secretValues = [
		"http://user:pass@host:8080/path",
		"Authorization: Basic abc123",
		"Bearer abc.def.ghi",
		"Basic dXNlcjpwYXNz",
		"Digest username=x, response=abc",
		"ghp_abcdefghijklmnopqrstuvwxyz",
		"sk-abcdefghijklmnopqrstuvwxyz",
		"AKIAABCDEFGHIJKLMNOP",
		"AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345",
		"xoxb-1234567890-abcdefghij",
		"-----BEGIN OPENSSH PRIVATE KEY-----",
		"token=abc",
		"password=123",
		"api_key=xyz",
		"C:/bin;secret=hunter2"
	];
	for (const value of secretValues) assert.equal(isSensitiveEnv("SOME_VAR", value), true, value);
	assert.equal(isSensitiveEnv("GDAL_HTTP_HEADER", "Authorization: Basic abc"), true);
	for (const value of ["C:/a;D:/b", "offscreen", "C:/OSGeo4W/share/gdal", "C:/Program Files/QGIS 3.44", "abc-def_123"]) {
		assert.equal(isSensitiveEnv("SOME_VAR", value), false, value);
	}
	const cleaned = sanitizeEnv({ GDAL_DATA: "C:/gdal", API_KEY: "secret", PATH: "C:/OSGeo4W/bin", TOKEN: "t", "BAD NAME": "x", NUM: 1 });
	assert.deepEqual(cleaned.env, { GDAL_DATA: "C:/gdal", PATH: "C:/OSGeo4W/bin" });
	assert.deepEqual(cleaned.rejected, ["API_KEY", "TOKEN", "BAD NAME", "NUM"]);
	assert.deepEqual(sanitizeEnv(null), { env: {}, rejected: [] });
	const store = createPrefsStore({ dataRoot: directory });
	const result = store.remember("gdal", { root: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal", MY_SECRET: "hunter2" } });
	assert.equal(result.persisted, true);
	assert.deepEqual(result.rejected, ["MY_SECRET"]);
	const text = readFileSync(store.file, "utf8");
	assert.equal(text.includes("hunter2"), false, "secret values must never reach the preferences file");
	assert.equal(text.includes("MY_SECRET"), false);
});

test("preference documents normalize partially malformed shapes", () => {
	assert.equal(normalizePrefsDocument(null), undefined);
	assert.equal(normalizePrefsDocument([]), undefined);
	assert.equal(normalizePrefsDocument({ schemaVersion: 1, tools: {} }), undefined);
	assert.deepEqual(normalizePrefsDocument({ schemaVersion: 2, tools: {} }).runtimes, {});
	assert.equal(normalizePrefsDocument({ schemaVersion: 99, tools: {} }), undefined);
	assert.equal(normalizePrefsDocument({ schemaVersion: 1, tools: [] }), undefined);
	const doc = normalizePrefsDocument({
		schemaVersion: 2,
		updatedAt: 7,
		tools: {
			gdal: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/a.exe", bad: 1 }, env: { GDAL_DATA: "C:/gdal", TOKEN: "x" } },
			qgis: null,
			empty: {},
			pdal: { binaries: {}, env: {}, root: "" }
		}
	});
	assert.deepEqual(doc.tools.gdal, { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/a.exe" }, env: { GDAL_DATA: "C:/gdal" } });
	assert.equal(Object.hasOwn(doc.tools, "qgis"), false);
	assert.equal(Object.hasOwn(doc.tools, "empty"), false);
	assert.equal(Object.hasOwn(doc.tools, "pdal"), false);
	assert.equal(doc.updatedAt, new Date(0).toISOString());
	assert.equal(doc.source, "confirmed");
});

test("schema v2 stores runtime entries, tools overrides and validates both", (t) => {
	const directory = scratch(t);
	const store = createPrefsStore({ dataRoot: directory });
	assert.deepEqual(store.read().runtimes, {});
	// Remembering Python once covers every Python skill via one runtime entry.
	const result = store.rememberRuntime("python", { path: "C:/Python/python.exe", env: { PYTHONPATH: "C:/libs", MY_TOKEN: "secret" } });
	assert.equal(result.persisted, true);
	assert.deepEqual(result.rejected, ["MY_TOKEN"]);
	assert.deepEqual(result.doc.runtimes.python, { path: "C:/Python/python.exe", env: { PYTHONPATH: "C:/libs" } });
	const text = readFileSync(store.file, "utf8");
	assert.equal(text.includes("secret"), false);
	assert.equal(JSON.parse(text).schemaVersion, 2);
	// Aliases resolve to the canonical runtime id and merge.
	store.rememberRuntime("qgis-lts", { path: "C:/QGIS-LTR" });
	assert.deepEqual(store.read().runtimes["qgis-ltr"], { path: "C:/QGIS-LTR" });
	store.rememberRuntime("PY", { path: "D:/Python/python.exe" });
	assert.equal(store.read().runtimes.python.path, "D:/Python/python.exe");
	assert.equal(store.read().runtimes.python.env.PYTHONPATH, "C:/libs");
	assert.deepEqual(rememberedRuntime(store, "python"), { path: "D:/Python/python.exe", env: { PYTHONPATH: "C:/libs" } });
	assert.deepEqual(rememberedRuntime(store, "qgis_lts"), { path: "C:/QGIS-LTR" });
	assert.equal(rememberedRuntime(store, "nope"), undefined);
	assert.equal(rememberedRuntime(undefined, "python"), undefined);
	assert.equal(store.rememberRuntime("", { path: "x" }).persisted, false);
	assert.equal(store.rememberRuntime(null, { path: "x" }).persisted, false);
	assert.equal(store.rememberRuntime("qgis", {}).persisted, true);
	assert.equal(store.read().runtimes.qgis, undefined);
	// Tools overrides and runtimes coexist without clobbering each other.
	store.remember("gdal", { root: "C:/OSGeo4W" });
	assert.deepEqual(store.read().tools.gdal, { root: "C:/OSGeo4W" });
	assert.equal(store.read().runtimes.python.path, "D:/Python/python.exe");
	assert.equal(store.saveRuntimes({ java: { path: "C:/JDK" } }).persisted, true);
	assert.deepEqual(store.read().runtimes, { java: { path: "C:/JDK" } });
	assert.deepEqual(store.read().tools.gdal, { root: "C:/OSGeo4W" });
	assert.equal(store.saveTools({ gdal: { binaries: { gdalinfo: "C:/gdalinfo.exe" } } }).persisted, true);
	assert.deepEqual(store.read().runtimes, { java: { path: "C:/JDK" } });
	assert.equal(store.read().tools.gdal.binaries.gdalinfo, "C:/gdalinfo.exe");
	assert.equal(store.saveRuntimes(undefined).persisted, true);
	assert.deepEqual(store.read().runtimes, {});
	assert.equal(store.saveTools(undefined).persisted, true);
	assert.deepEqual(store.read().tools, {});
	// clear empties both maps, and the normalizer tolerates runtimes-only documents.
	store.rememberRuntime("java", { path: "C:/JDK" });
	store.clear();
	assert.deepEqual(store.read().runtimes, {});
	assert.deepEqual(store.read().tools, {});
	const runtimesOnly = normalizePrefsDocument({ schemaVersion: 2, runtimes: { python: { root: "C:/py" }, nope: { path: "C:/x" }, qgis: { path: "" }, dotnet: { path: 42, env: { DOTNET_ROOT: "C:/dotnet", TOKEN: "x" } } } });
	assert.deepEqual(runtimesOnly.runtimes, { python: { path: "C:/py" }, dotnet: { env: { DOTNET_ROOT: "C:/dotnet" } } });
	assert.deepEqual(runtimesOnly.tools, {});
	assert.equal(normalizePrefsDocument({ schemaVersion: 2, runtimes: [] }), undefined);
	assert.equal(normalizePrefsDocument({ schemaVersion: 2, tools: [], runtimes: {} }), undefined);
	const both = normalizePrefsDocument({ schemaVersion: 2, tools: { gdal: { root: "C:/g" } }, runtimes: { java: { path: "C:/jdk" } } });
	assert.deepEqual(both.tools, { gdal: { root: "C:/g" } });
	assert.deepEqual(both.runtimes, { java: { path: "C:/jdk" } });
});

test("unwritable runtime remembering degrades to memory and sensitive env stays out", (t) => {
	const directory = scratch(t);
	const io = { writeFileSync() { throw Object.assign(new Error("denied"), { code: "EACCES" }); }, renameSync() {}, unlinkSync() {}, mkdirSync() {} };
	const store = createPrefsStore({ dataRoot: join(directory, "ro"), io });
	const result = store.rememberRuntime("java", { path: "C:/JDK/bin/java.exe", env: { JAVA_HOME: "C:/JDK", MY_SECRET: "hunter2" } });
	assert.equal(result.persisted, false);
	assert.match(result.error, /EACCES/u);
	assert.deepEqual(result.rejected, ["MY_SECRET"]);
	assert.equal(result.doc.runtimes.java.path, "C:/JDK/bin/java.exe");
	assert.equal(JSON.stringify(result.doc).includes("hunter2"), false);
	assert.equal(store.read().runtimes.java.path, "C:/JDK/bin/java.exe");
	const memory = memoryStore({ memory: true });
	assert.deepEqual(memory.read().runtimes, {});
	assert.equal(memory.write({ schemaVersion: 2, tools: {}, runtimes: { python: { path: "C:/py" } } }).persisted, false);
	assert.equal(memory.read().runtimes.python.path, "C:/py");
});

test("atomicWriteFile cleans up its temp file on failure", (t) => {
	const directory = scratch(t);
	const target = join(directory, "nested", "prefs.json");
	atomicWriteFile(target, "hello\n");
	assert.equal(readFileSync(target, "utf8"), "hello\n");
	let removed;
	const failing = {
		mkdirSync() {},
		writeFileSync(path) {
			writeFileSync(path, "x");
		},
		renameSync() {
			throw Object.assign(new Error("rename failed"), { code: "EXDEV" });
		},
		unlinkSync(path) {
			removed = path;
			rmSync(path, { force: true });
		}
	};
	assert.throws(() => atomicWriteFile(join(directory, "target.json"), "data", failing), /rename failed/u);
	assert.ok(removed !== undefined && removed.endsWith(".tmp"), "the temp file must be removed on failure");
	// Even if cleanup fails the original error surfaces.
	const cleanupFails = { ...failing, unlinkSync() { throw new Error("cannot unlink"); } };
	assert.throws(() => atomicWriteFile(join(directory, "target.json"), "data", cleanupFails), /rename failed/u);
	// Directory creation failure surfaces too.
	const mkdirFails = { mkdirSync() { throw Object.assign(new Error("no dir"), { code: "EACCES" }); } };
	assert.throws(() => atomicWriteFile(join(directory, "missing", "prefs.json"), "x", mkdirFails), /no dir/u);
});

test("an unreadable preferences file degrades to empty without throwing", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "plugin-data", "opengis-skill"), { recursive: true });
	const existing = createPrefsStore({ dataRoot: directory });
	writeFileSync(existing.file, JSON.stringify({ schemaVersion: 2, tools: { gdal: { root: "C:/OSGeo4W" } } }), "utf8");
	const store = createPrefsStore({ dataRoot: directory, io: { readFileSync() { throw Object.assign(new Error("denied"), { code: "EACCES" }); } } });
	assert.deepEqual(store.read().tools, {});
	assert.match(store.lastError, /EACCES/u);
	// Corrupt backup failing also degrades.
	const directory2 = scratch(t);
	const store2 = createPrefsStore({ dataRoot: directory2 });
	assert.equal(store2.remember("gdal", { root: "C:/OSGeo4W" }).persisted, true);
	writeFileSync(store2.file, "{bad", "utf8");
	const store3 = createPrefsStore({ dataRoot: directory2, io: { renameSync() { throw new Error("rename denied"); }, unlinkSync() { throw new Error("unlink denied"); } } });
	assert.deepEqual(store3.read().tools, {});
});

test("a UTF-8 BOM preferences file is valid for read, readOnly and diagnose-safe reads", (t) => {
	const directory = scratch(t);
	const store = createPrefsStore({ dataRoot: directory });
	const doc = { schemaVersion: 2, tools: { gdal: { root: "C:/OSGeo4W" } }, runtimes: { python: { path: "C:/Python/python.exe" } }, updatedAt: new Date(0).toISOString(), source: "confirmed" };
	mkdirSync(join(directory, "plugin-data", "opengis-skill"), { recursive: true });
	const file = preferencesPath({ dataRoot: directory });
	writeFileSync(file, "\uFEFF" + JSON.stringify(doc, null, 2), "utf8");
	const read = store.read();
	assert.equal(read.tools.gdal.root, "C:/OSGeo4W");
	assert.equal(read.runtimes.python.path, "C:/Python/python.exe");
	assert.equal(store.lastError, null, "a BOM must not be treated as corruption");
	assert.equal(existsSync(file + PREFS_BACKUP_SUFFIX), false, "a BOM file must not be backed up");
	const readOnly = readPreferencesReadOnly(file);
	assert.equal(readOnly.error, null);
	assert.equal(readOnly.exists, true);
	assert.equal(readOnly.doc.tools.gdal.root, "C:/OSGeo4W");
	const viaStore = store.readOnly();
	assert.equal(viaStore.error, null);
	assert.equal(viaStore.doc.runtimes.python.path, "C:/Python/python.exe");
	// A BOM file also normalizes cleanly when writing back.
	const result = store.remember("qgis", { root: "C:/QGIS" });
	assert.equal(result.persisted, true);
	assert.equal(JSON.parse(readFileSync(file, "utf8")).tools.qgis.root, "C:/QGIS");
	// A BOM-prefixed corrupt file is still corrupt and backed up by read().
	writeFileSync(file, "\uFEFF{bad", "utf8");
	assert.deepEqual(store.read().tools, {});
	assert.match(store.lastError, /corrupt/u);
	assert.equal(existsSync(file + PREFS_BACKUP_SUFFIX), true);
});

test("remember rejects unknown runtimes and libraries instead of writing unusable entries", (t) => {
	const directory = scratch(t);
	const store = createPrefsStore({ dataRoot: directory });
	const unknownRuntime = store.rememberRuntime("bogus-runtime", { path: "C:/x" });
	assert.equal(unknownRuntime.persisted, false);
	assert.match(unknownRuntime.error, /invalid runtime id/u);
	assert.match(unknownRuntime.error, /bogus-runtime/u);
	assert.equal(store.read().runtimes["bogus-runtime"], undefined);
	assert.equal(existsSync(store.file), false, "a rejected remember must not create the file");
	const unknownLibrary = store.remember("not-a-library", { root: "C:/x" });
	assert.equal(unknownLibrary.persisted, false);
	assert.match(unknownLibrary.error, /invalid library id/u);
	assert.match(unknownLibrary.error, /not-a-library/u);
	assert.equal(store.read().tools["not-a-library"], undefined);
	const unknownAlias = store.remember("no-such-tool", { root: "C:/x" });
	assert.equal(unknownAlias.persisted, false);
	// Known aliases resolve to the canonical id; docker is accepted as an extra tool.
	assert.equal(store.remember("GDAL", { root: "C:/OSGeo4W" }).persisted, true);
	assert.deepEqual(store.read().tools.gdal, { root: "C:/OSGeo4W" });
	assert.equal(store.remember("qgis_process", { root: "C:/QGIS" }).persisted, true);
	assert.deepEqual(store.read().tools.qgis, { root: "C:/QGIS" });
	assert.equal(store.remember("docker", { binaries: { docker: "C:/Docker/docker.exe" } }).persisted, true);
	assert.equal(store.read().tools.docker.binaries.docker, "C:/Docker/docker.exe");
	// Paths stored in preferences are trimmed and unquoted as well.
	store.rememberRuntime("PY", { path: '  "C:/Python/python.exe"  ' });
	assert.equal(store.read().runtimes.python.path, "C:/Python/python.exe");
	store.remember("qgis", { root: "  'C:/Program Files/QGIS 3.44'  " });
	assert.equal(store.read().tools.qgis.root, "C:/Program Files/QGIS 3.44");
});

test("atomicWriteFile uses a unique temp name and tightens permissions where supported", (t) => {
	const directory = scratch(t);
	const target = join(directory, "prefs.json");
	const temps = [];
	const io = {
		mkdirSync() {},
		writeFileSync(path, text) {
			temps.push(path);
			writeFileSync(path, text);
		},
		renameSync(from, to) {
			writeFileSync(to, readFileSync(from, "utf8"));
			rmSync(from, { force: true });
		},
		unlinkSync(path) {
			rmSync(path, { force: true });
		}
	};
	atomicWriteFile(target, "one", io);
	atomicWriteFile(target, "two", io);
	assert.equal(temps.length, 2);
	assert.notEqual(temps[0], temps[1], "same-millisecond writes must use distinct temp files");
	for (const temp of temps) assert.match(temp, /\.tmp$/u);
	assert.equal(readFileSync(target, "utf8"), "two");
	// Real write path: no temp files are left behind and the file is readable.
	const real = join(directory, "nested", "prefs.json");
	atomicWriteFile(real, "hello\n");
	assert.equal(readFileSync(real, "utf8"), "hello\n");
	assert.deepEqual(readdirSync(join(directory, "nested")), ["prefs.json"]);
	if (process.platform !== "win32") {
		assert.equal(statSync(real).mode & 0o777, 0o600);
		assert.equal(statSync(join(directory, "nested")).mode & 0o777, 0o700);
	}
	// A failing mode change is ignored once the rename succeeded.
	const chmodFails = { ...io, chmodSync() { throw new Error("EPERM"); } };
	atomicWriteFile(join(directory, "chmod.json"), "ok", chmodFails);
	assert.equal(readFileSync(join(directory, "chmod.json"), "utf8"), "ok");
});

test("prefs store readOnly does not back up a corrupt file and reports the error", (t) => {
	const directory = scratch(t);
	const store = createPrefsStore({ dataRoot: directory });
	assert.equal(store.remember("gdal", { root: "C:/OSGeo4W" }).persisted, true);
	writeFileSync(store.file, "{broken", "utf8");
	const snapshot = store.readOnly();
	assert.deepEqual(snapshot.doc.tools, {});
	assert.equal(snapshot.exists, true);
	assert.match(snapshot.error, /corrupt/u);
	assert.equal(existsSync(store.file + PREFS_BACKUP_SUFFIX), false, "readOnly must never create a backup");
	assert.equal(store.lastError, null, "readOnly must not mutate lastError");
	// fallback/memory stores expose their in-memory document without touching disk.
	const memory = createPrefsStore({ dataRoot: directory, memory: true });
	assert.deepEqual(memory.readOnly(), { doc: memory.read(), exists: false, error: null });
});
