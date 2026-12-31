import assert from "node:assert/strict";
import test from "node:test";
import { createIntentStore } from "../lib/intent.js";
import { DENY_REASON, SKIP_ENV, analyzeCommandText, argumentText, classifyExecutable, commandOfSegment, createPreExecuteListener, evaluateCall, findGisBinaries, isCommandTool, isNeverBlocked, isReadOnlySegment, tokenizeCommand } from "../lib/policy.js";

const agent = { id: "session-1" };
const call = (name, args, who = agent) => ({ name, arguments: args, agent: who });

test("argument text flattens strings only and tolerates depth", () => {
	assert.equal(argumentText({ command: "gdalwarp a b", nested: { x: ["y", 1, null] } }), "gdalwarp a b\ny");
	assert.equal(argumentText(undefined), "");
	assert.equal(argumentText({ deep: { a: { b: { c: { d: { e: { f: { g: "too deep" } } } } } } } }), "");
	assert.equal(argumentText("raw string"), "raw string");
});

test("tokenizeCommand splits on pipes/semicolons and strips quotes", () => {
	const { segments, tokens } = tokenizeCommand("gdalwarp -q 'in file.tif' \"out file.tif\" && gdalinfo --version; echo done");
	assert.equal(segments.length, 3);
	assert.deepEqual(segments[0], ["gdalwarp", "-q", "in file.tif", "out file.tif"]);
	assert.deepEqual(segments[1], ["gdalinfo", "--version"]);
	assert.deepEqual(segments[2], ["echo", "done"]);
	assert.ok(tokens.includes("gdalinfo"));
	assert.deepEqual(tokenizeCommand("").segments, []);
	assert.deepEqual(tokenizeCommand("( ls )").segments, [["ls"]]);
});

test("classifyExecutable strips paths and Windows extensions", () => {
	assert.deepEqual(classifyExecutable("C:\\OSGeo4W\\bin\\ogr2ogr.exe"), { name: "ogr2ogr", library: "gdal", libraries: ["gdal"], path: "C:\\OSGeo4W\\bin\\ogr2ogr.exe" });
	assert.equal(classifyExecutable("/usr/bin/qgis_process").library, "qgis");
	assert.equal(classifyExecutable("python.exe").library, null);
	assert.equal(classifyExecutable("").name, "");
	// Both separators are handled in the basename, including a doubled separator and a trailing segment.
	assert.equal(classifyExecutable("C:/mixed\\dir//gdalwarp.EXE").name, "gdalwarp");
	assert.equal(classifyExecutable("gdalwarp").path, null);
	assert.equal(classifyExecutable("/").name, "");
	assert.equal(classifyExecutable("C:\\").name, "");
	// A wrapper command still resolves its inner executable for the guard.
	assert.equal(commandOfSegment(["sudo", "gdalwarp", "a", "b"]).token, "gdalwarp");
	assert.equal(commandOfSegment(["env", "FOO=1", "gdalwarp", "a"]).token, "gdalwarp");
	assert.equal(commandOfSegment(["FOO=1", "gdalinfo", "--version"]).token, "gdalinfo");
	assert.equal(commandOfSegment(["FOO=1"]), undefined);
	assert.equal(commandOfSegment([]), undefined);
	assert.equal(commandOfSegment(["python.exe", "-c", "x"]).kind, "python");
	assert.equal(commandOfSegment(["C:\\Python312\\python.exe", "-c", "x"]).kind, "python");
	assert.equal(commandOfSegment(["C:\\Tools\\gdalwarp.exe"]).token, "C:\\Tools\\gdalwarp.exe");
});

test("isReadOnlySegment recognises probes and rejects write operations", () => {
	const first = (text) => commandOfSegment(tokenizeCommand(text).segments[0]);
	const probe = (text) => isReadOnlySegment(first(text));
	assert.equal(probe("gdalinfo --version"), true);
	assert.equal(probe("gdalinfo -json in.tif"), true);
	assert.equal(probe("ogrinfo -so in.gpkg layer"), true);
	assert.equal(probe("gdalwarp -t_srs EPSG:4326 in.tif out.tif"), false);
	assert.equal(probe("ogr2ogr -f GPKG out.gpkg in.shp"), false);
	assert.equal(probe("pdal info in.las"), true);
	assert.equal(probe("pdal translate in.las out.laz"), false);
	assert.equal(probe("qgis_process list --json"), true);
	assert.equal(probe("qgis_process run native:buffer"), false);
	assert.equal(probe("mapserv -v"), true);
	assert.equal(probe("python -c 'print(1)'"), false);
	assert.equal(probe("python -m pip list"), true);
	assert.equal(probe("npm ls maplibre-gl"), true);
	assert.equal(probe("npm view leaflet version"), true);
	assert.equal(probe("npm run dev"), false);
	assert.equal(probe("pip list"), true);
	assert.equal(probe("pip install geopandas"), false);
	assert.equal(probe("docker images"), true);
	assert.equal(probe("docker run --rm opendronemap/odm"), false);
	assert.equal(probe("docker compose config"), true);
	assert.equal(probe("docker compose up -d"), false);
	assert.equal(probe("docker ps"), true);
	assert.equal(probe("curl https://example.com"), true);
	assert.equal(probe("git status"), true);
	assert.equal(probe("git checkout main"), false);
	assert.equal(probe("ls -la"), false);
	assert.equal(probe("FOO=bar gdalinfo --version"), true);
	assert.equal(isReadOnlySegment(undefined), true);
	assert.equal(isReadOnlySegment(commandOfSegment([])), true);
	assert.equal(isReadOnlySegment(commandOfSegment(["python", "-c", "x"])), false);
	assert.equal(probe("sudo gdalinfo --version"), true);
	assert.equal(probe("C:\\OSGeo4W\\bin\\gdalinfo.exe --version"), true);
});

test("findGisBinaries and analyzeCommandText classify commands", () => {
	const found = findGisBinaries("gdalwarp -t_srs EPSG:4326 in.tif out.tif && ogr2ogr -f GPKG out.gpkg in.shp");
	assert.deepEqual(found.map((entry) => entry.name), ["gdalwarp", "ogr2ogr"]);
	assert.deepEqual(found[0].library, "gdal");
	const probeOnly = analyzeCommandText("gdalinfo --version");
	assert.equal(probeOnly.kind, "probe");
	const unrelated = analyzeCommandText("echo hello && ls -la");
	assert.equal(unrelated.kind, "unrelated");
	assert.equal(analyzeCommandText("").kind, "unrelated");
	const gis = analyzeCommandText("gdalwarp -t_srs EPSG:4326 in.tif out.tif");
	assert.equal(gis.kind, "gis");
	assert.deepEqual(gis.libraries, ["gdal"]);
	assert.equal(gis.write, true);
	const python = analyzeCommandText("python -c 'import geopandas as gpd; gpd.read_file(\"a.gpkg\")'");
	assert.equal(python.kind, "gis");
	assert.deepEqual(python.libraries, ["geopandas"]);
	const sql = analyzeCommandText("psql -h localhost -c 'SELECT ST_Intersects(a.geom, b.geom) FROM a, b'");
	assert.equal(sql.kind, "gis");
	assert.deepEqual(sql.libraries, ["postgis"]);
	const selectOnly = analyzeCommandText("psql -c 'SELECT 1'");
	assert.equal(selectOnly.kind, "unrelated");
	const install = analyzeCommandText("pip install geopandas shapely");
	assert.equal(install.kind, "gis");
	assert.equal(install.install, true);
	assert.ok(install.libraries.includes("geopandas"));
	const npmInstall = analyzeCommandText("npm install maplibre-gl leaflet");
	assert.equal(npmInstall.kind, "gis");
	assert.ok(npmInstall.libraries.includes("maplibre-gl-js"));
	assert.ok(npmInstall.libraries.includes("leaflet"));
	const unrelatedInstall = analyzeCommandText("pip install requests");
	assert.equal(unrelatedInstall.kind, "unrelated", JSON.stringify(unrelatedInstall));
	const dockerRun = analyzeCommandText("docker run --rm -v data:/code/data opendronemap/odm --dsm");
	assert.equal(dockerRun.kind, "gis");
	assert.deepEqual(dockerRun.libraries, ["opendronemap"]);
	const gdalInfoJson = analyzeCommandText("gdalinfo -json in.tif");
	assert.equal(gdalInfoJson.kind, "probe");
	const heavy = analyzeCommandText("python -c 'import gdal; print(1)'");
	assert.deepEqual(heavy.libraries, ["gdal"]);
});

test("isCommandTool and isNeverBlocked encode the guard scope", () => {
	assert.equal(isCommandTool("bash"), true);
	assert.equal(isCommandTool("pwsh"), true);
	assert.equal(isCommandTool("ops_bash"), true);
	assert.equal(isCommandTool("read"), false);
	assert.equal(isCommandTool("run_code"), false);
	assert.equal(isNeverBlocked("run_code"), true);
	assert.equal(isNeverBlocked("bash"), false);
});

test("evaluateCall never blocks run_code, non-command tools or read-only probes", () => {
	const intent = createIntentStore();
	const verdict = (name, args) => evaluateCall(call(name, args), { intent });
	assert.equal(verdict("run_code", { code: "await tools.bash({command:'gdalwarp x'})" }).decision, "allow");
	assert.equal(verdict("run_code", { code: "gdalwarp x" }).reason, "never-blocked-or-unknown-tool");
	assert.equal(verdict("bash", { command: "gdalinfo --version" }).reason, "probe");
	assert.equal(verdict("bash", { command: "ls -la" }).reason, "unrelated");
	assert.equal(verdict("bash", { command: "gdalwarp -t_srs EPSG:4326 in.tif out.tif" }).decision, "deny");
	assert.equal(verdict("bash", { command: "gdalwarp -t_srs EPSG:4326 in.tif out.tif" }).reason.includes(DENY_REASON), true);
	assert.equal(verdict("pwsh", { command: "& 'C:\\OSGeo4W\\bin\\ogr2ogr.exe' -f GPKG out.gpkg in.shp" }).decision, "deny");
	assert.equal(verdict("read", { file_path: "C:/OSGeo4W/bin/gdalwarp.exe" }).decision, "allow");
	assert.equal(verdict("read", { file_path: "C:/OSGeo4W/bin/gdalwarp.exe" }).reason, "not-a-command-tool");
	assert.equal(evaluateCall(call("", {}), { intent }).decision, "allow");
	assert.equal(evaluateCall({ name: "bash", arguments: { command: "gdalwarp a b" } }, { intent, isShellTool: () => false }).decision, "allow");
	assert.equal(evaluateCall({ name: "custom_shell", arguments: { command: "gdalwarp a b" } }, { intent: createIntentStore(), isShellTool: (name) => name === "custom_shell" }).decision, "deny");
});

test("evaluateCall allows confirmed plans that match and denies mismatches", () => {
	const intent = createIntentStore();
	intent.record(agent, { task: "重投影", library: "gdal", skill: "gdal", binaries: { gdalwarp: "C:/OSGeo4W/bin/gdalwarp.exe" }, usage: "gdalwarp -t_srs EPSG:3857 in.tif out.tif", status: "confirmed" });
	const ok = evaluateCall(call("bash", { command: "gdalwarp -t_srs EPSG:3857 in.tif out.tif" }), { intent });
	assert.equal(ok.decision, "allow");
	assert.equal(ok.reason, "matches-confirmed-plan");
	assert.equal(ok.record.library, "gdal");
	const mismatch = evaluateCall(call("bash", { command: "qgis_process run native:buffer" }), { intent });
	assert.equal(mismatch.decision, "deny");
	assert.ok(mismatch.reason.includes("不一致"));
	const otherAgent = evaluateCall(call("bash", { command: "gdalwarp -t_srs EPSG:3857 in.tif out.tif" }, { id: "session-2" }), { intent });
	assert.equal(otherAgent.decision, "deny");
	assert.ok(otherAgent.reason.includes("尚未确认"));
	const noIntent = evaluateCall(call("bash", { command: "gdalwarp -t_srs EPSG:3857 in.tif out.tif" }), {});
	assert.equal(noIntent.decision, "deny");
});

test("createPreExecuteListener delegates, passes failures through and honors the disable switch", async () => {
	const intent = createIntentStore();
	const next = async () => ({ kind: "allow" });
	const listener = createPreExecuteListener({ intent, environment: {} });
	assert.deepEqual(await listener(call("bash", { command: "ls" }), next), { kind: "allow" });
	const denied = await listener(call("bash", { command: "gdalwarp a b" }), next);
	assert.equal(denied.kind, "deny");
	assert.ok(denied.reason.includes(DENY_REASON));
	assert.deepEqual(await listener(call("run_code", { code: "gdalwarp a b" }), next), { kind: "allow" });
	const disabled = createPreExecuteListener({ intent, environment: { [SKIP_ENV]: "1" } });
	assert.deepEqual(await disabled(call("bash", { command: "gdalwarp a b" }), next), { kind: "allow" });
	// A throwing intent implementation must never block the call.
	const broken = createPreExecuteListener({ intent: { matches() { throw new Error("boom"); } }, environment: {} });
	assert.deepEqual(await broken(call("bash", { command: "gdalwarp a b" }), next), { kind: "allow" });
	// Confirmed plans pass through the listener.
	intent.record(agent, { task: "重投影", library: "gdal", skill: "gdal", binaries: {}, usage: "gdalwarp -t_srs EPSG:3857 in.tif out.tif", status: "direct" });
	assert.deepEqual(await listener(call("bash", { command: "gdalwarp -t_srs EPSG:3857 in.tif out.tif" }), next), { kind: "allow" });
});