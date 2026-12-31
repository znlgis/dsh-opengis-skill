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

test("write arguments win over help/version flags and broad read-only words", () => {
	const first = (text) => commandOfSegment(tokenizeCommand(text).segments[0]);
	const probe = (text) => isReadOnlySegment(first(text));
	const a1 = analyzeCommandText("gdalwarp --help --overwrite in.tif out.tif");
	assert.equal(a1.kind, "gis");
	const a2 = analyzeCommandText("ogr2ogr --help -f GPKG out.gpkg in.shp");
	assert.equal(a2.kind, "gis");
	// --debug/--json/--metadata/--summary/status/info/show/ls/list are no longer
	// generic probe flags: only true help/version flags and explicit query rules count.
	assert.equal(analyzeCommandText("gdalwarp --debug on in.tif out.tif").kind, "gis");
	assert.equal(analyzeCommandText("gdalwarp --json in.tif out.tif").kind, "gis");
	assert.equal(analyzeCommandText("gdalwarp --metadata in.tif out.tif").kind, "gis");
	assert.equal(probe("gdalwarp --help --overwrite in.tif out.tif"), false);
	assert.equal(probe("ogr2ogr --help -f GPKG out.gpkg in.shp"), false);
	assert.equal(probe("gdalwarp --debug on in.tif out.tif"), false);
	assert.equal(probe("gdalwarp --json in.tif out.tif"), false);
	assert.equal(probe("gdalwarp -t_srs EPSG:4326 in.tif out.tif --version"), true);
	// Real read-only probes still pass.
	assert.equal(probe("gdalinfo --version"), true);
	assert.equal(probe("gdalinfo --help"), true);
	assert.equal(probe("gdalinfo -json in.tif"), true);
	assert.equal(probe("ogrinfo -so in.gpkg layer"), true);
	assert.equal(probe("pdal info --summary in.las"), true);
	assert.equal(probe("qgis_process list --json"), true);
	assert.equal(probe("qgis_process help --json"), true);
	assert.equal(probe("docker container ls"), true);
	assert.equal(probe("curl https://example.com"), true);
	assert.equal(probe("wget https://example.com"), true);
	const intent = createIntentStore();
	const verdict = evaluateCall(call("bash", { command: "gdalwarp --help --overwrite in.tif out.tif" }), { intent });
	assert.equal(verdict.decision, "deny");
});

test("single & splits segments without breaking redirections", () => {
	const split = tokenizeCommand("gdalinfo --version & gdalwarp in.tif out.tif");
	assert.equal(split.segments.length, 2);
	assert.deepEqual(split.segments[0], ["gdalinfo", "--version"]);
	assert.deepEqual(split.segments[1], ["gdalwarp", "in.tif", "out.tif"]);
	assert.equal(analyzeCommandText("gdalinfo --version & gdalwarp -t_srs EPSG:4326 in.tif out.tif").kind, "gis");
	assert.equal(analyzeCommandText("gdalinfo --version & gdalwarp in.tif out.tif").kind, "gis");
	assert.equal(analyzeCommandText("echo hi & gdalwarp in.tif out.tif").kind, "gis");
	// "gdalinfo --version" alone mixed with a harmless unrelated command stays a probe.
	assert.equal(analyzeCommandText("gdalinfo --version & echo done").kind, "probe");
	assert.equal(analyzeCommandText("echo hi && gdalinfo --version").kind, "probe");
	// Redirections must not split the command.
	const redirect = tokenizeCommand("gdalinfo in.tif 2>&1 & gdalinfo --version");
	assert.equal(redirect.segments.length, 2);
	assert.ok(redirect.segments[0].includes("2>&1"));
	assert.equal(tokenizeCommand("gdalwarp in.tif out.tif >& log.txt").segments.length, 1);
	assert.equal(tokenizeCommand("gdalwarp in.tif out.tif &> log.txt").segments.length, 1);
	assert.equal(analyzeCommandText("gdalinfo --version 2>&1").kind, "probe");
	assert.equal(analyzeCommandText("gdalwarp in.tif out.tif 2>&1").kind, "gis");
	assert.equal(analyzeCommandText("gdalwarp in.tif out.tif &> log.txt").kind, "gis");
	// Existing separators keep working alongside single &.
	assert.equal(tokenizeCommand("gdalinfo --version && echo ok").segments.length, 2);
	assert.equal(tokenizeCommand("gdalinfo --version || echo fail").segments.length, 2);
	assert.equal(tokenizeCommand("gdalinfo --version | cat").segments.length, 2);
	assert.equal(tokenizeCommand("gdalinfo --version\ngdalwarp in.tif out.tif").segments.length, 2);
});

test("docker subcommand groups are parsed before deciding read-only", () => {
	const first = (text) => commandOfSegment(tokenizeCommand(text).segments[0]);
	const probe = (text) => isReadOnlySegment(first(text));
	assert.equal(probe("docker container ls"), true);
	assert.equal(probe("docker container ps"), true);
	assert.equal(probe("docker container inspect box"), true);
	assert.equal(probe("docker container logs box"), true);
	assert.equal(probe("docker image ls"), true);
	assert.equal(probe("docker image inspect img"), true);
	assert.equal(probe("docker system df"), true);
	assert.equal(probe("docker compose config"), true);
	assert.equal(probe("docker compose -f compose.yml config"), true);
	assert.equal(probe("docker container run --rm alpine echo hi"), false);
	assert.equal(probe("docker image build ."), false);
	assert.equal(probe("docker build ."), false);
	assert.equal(probe("docker system prune -f"), false);
	assert.equal(probe("docker compose -f compose.yml up -d"), false);
	assert.equal(probe("docker pull opendronemap/odm"), false);
	assert.equal(probe("docker run --rm opendronemap/odm"), false);
	assert.equal(probe("docker -H tcp://host ps"), true);
	// container run with a GIS image or inner command is a GIS operation.
	const odm = analyzeCommandText("docker container run --rm -v data:/code/data opendronemap/odm --dsm");
	assert.equal(odm.kind, "gis");
	assert.deepEqual(odm.libraries, ["opendronemap"]);
	const inner = analyzeCommandText("docker container run --rm ghcr.io/osgeo/gdal:latest gdalwarp -t_srs EPSG:4326 in.tif out.tif");
	assert.equal(inner.kind, "gis");
	assert.deepEqual(inner.libraries, ["gdal"]);
	const geoserver = analyzeCommandText("docker run -d -p 8080:8080 --name geoserver docker.osgeo.org/geoserver:3.0.2");
	assert.equal(geoserver.kind, "gis");
	assert.deepEqual(geoserver.libraries, ["geoserver"]);
	const exec = analyzeCommandText("docker exec -it box gdalwarp -t_srs EPSG:4326 in.tif out.tif");
	assert.equal(exec.kind, "gis");
	assert.deepEqual(exec.libraries, ["gdal"]);
	const shell = analyzeCommandText('docker run --rm alpine sh -c "gdalwarp in.tif out.tif"');
	assert.equal(shell.kind, "gis");
	assert.equal(analyzeCommandText("docker container run --rm alpine echo hi").kind, "unrelated");
	assert.equal(analyzeCommandText("docker build .").kind, "unrelated");
});

test("python import detection is order independent", () => {
	const sequence = [
		"python -c 'import osgeo; from osgeo import gdal' && gdalinfo --version",
		"python -c 'import shapely; print(shapely.__version__)'",
		"python -c 'import gdal'",
		"python -c 'from pyproj import Transformer'",
		"python -c 'import duckdb; con=duckdb.connect()'"
	];
	const expected = [["gdal"], ["shapely"], ["gdal"], ["proj"], ["duckdb-spatial"]];
	for (let round = 0; round < 3; round += 1) {
		for (let index = 0; index < sequence.length; index += 1) {
			const analysis = analyzeCommandText(sequence[index]);
			assert.equal(analysis.kind, "gis", sequence[index]);
			assert.deepEqual(analysis.libraries, expected[index], sequence[index]);
		}
	}
	// Repeating the same source yields the same result.
	const source = "python -c 'import geopandas as gpd; gpd.read_file(\"a.gpkg\")'";
	assert.deepEqual(analyzeCommandText(source).libraries, ["geopandas"]);
	assert.deepEqual(analyzeCommandText(source).libraries, ["geopandas"]);
});

test("only executable positions count as GIS binaries", () => {
	// Ordinary arguments, redirect targets and words in text are not GIS binaries.
	for (const text of ["dotnet build", "java -jar app.jar", "grep grass notes.txt", 'echo "gdalwarp a b"', 'node -e "console.log(1)"', "git checkout main"]) {
		assert.deepEqual(findGisBinaries(text), [], text);
		assert.equal(analyzeCommandText(text).kind, "unrelated", text);
	}
	const intent = createIntentStore();
	for (const text of ["dotnet build", "java -jar app.jar", "grep grass notes.txt", 'echo "gdalwarp a b"', 'node -e "console.log(1)"']) {
		assert.equal(evaluateCall(call("bash", { command: text }), { intent }).decision, "allow", text);
	}
	// Wrappers still resolve the wrapped executable position.
	for (const text of ["sudo gdalwarp a b", "env FOO=1 gdalwarp a b", "timeout 30 gdalwarp a b", "nohup gdalwarp a b", "nice -n 10 gdalwarp a b", "command gdalwarp a b", "xargs gdalwarp a b"]) {
		assert.deepEqual(findGisBinaries(text).map((entry) => entry.name), ["gdalwarp"], text);
		assert.equal(analyzeCommandText(text).kind, "gis", text);
		assert.equal(evaluateCall(call("bash", { command: text }), { intent }).decision, "deny", text);
	}
	// which/where only look the binary up: recognised as GIS-aware probes, allowed.
	for (const text of ["which gdalwarp", "where gdalwarp"]) {
		assert.deepEqual(findGisBinaries(text).map((entry) => entry.name), ["gdalwarp"], text);
		assert.equal(analyzeCommandText(text).kind, "probe", text);
		assert.equal(evaluateCall(call("bash", { command: text }), { intent }).decision, "allow", text);
	}
	// Real GIS commands and nested shell scripts are still detected and denied.
	for (const text of ["gdalwarp -t_srs EPSG:4326 in.tif out.tif", "ogr2ogr -f GPKG out.gpkg in.shp", 'bash -c "gdalwarp -t_srs EPSG:4326 in.tif out.tif"', 'sh -lc "ogr2ogr -f GPKG out.gpkg in.shp"', 'powershell -Command "gdalwarp in.tif out.tif"', 'cmd /c "gdalwarp in.tif out.tif"']) {
		assert.equal(analyzeCommandText(text).kind, "gis", text);
		assert.equal(evaluateCall(call("bash", { command: text }), { intent }).decision, "deny", text);
	}
	assert.equal(analyzeCommandText('bash -c "gdalinfo --version"').kind, "probe");
	assert.equal(analyzeCommandText('bash -c "echo hi"').kind, "probe");
	// A confirmed GDAL plan allows its direct command and nested shell form, but
	// still rejects a call that mixes in another GIS library.
	intent.record(agent, { task: "重投影", library: "gdal", skill: "gdal", binaries: { gdalwarp: "C:/OSGeo4W/bin/gdalwarp.exe" }, usage: "gdalwarp -t_srs EPSG:3857 in.tif out.tif", status: "confirmed" });
	assert.equal(evaluateCall(call("bash", { command: "gdalwarp -t_srs EPSG:3857 in.tif out.tif" }), { intent }).decision, "allow");
	assert.equal(evaluateCall(call("bash", { command: 'bash -c "gdalwarp -t_srs EPSG:3857 in.tif out.tif"' }), { intent }).decision, "allow");
	const mixed = evaluateCall(call("bash", { command: "gdalwarp -t_srs EPSG:3857 in.tif out.tif && psql -c \"SELECT ST_Intersects(a.geom, b.geom) FROM a, b\"" }), { intent });
	assert.equal(mixed.decision, "deny");
	assert.ok(mixed.reason.includes("不一致"));
});

test("curl/wget write, upload and data flags are not read-only", () => {
	const first = (text) => commandOfSegment(tokenizeCommand(text).segments[0]);
	const probe = (text) => isReadOnlySegment(first(text));
	for (const text of ["curl -o out.tif https://example.com/x", "curl -O https://example.com/x", "curl --upload-file f https://example.com", "curl -d x https://example.com", "curl --data x https://example.com", "curl -T f https://example.com", "wget -O out.tif https://example.com/x"]) {
		assert.equal(probe(text), false, text);
		assert.notEqual(analyzeCommandText(text).kind, "probe", text);
		assert.equal(evaluateCall(call("bash", { command: text }), { intent: createIntentStore() }).decision, "allow", text);
	}
	assert.equal(probe("curl https://example.com"), true);
	assert.equal(probe("curl -s https://example.com"), true);
	assert.equal(probe("wget https://example.com"), true);
});

test("package installs and duckdb spatial SQL are detected", () => {
	const gdalPin = analyzeCommandText("pip install gdal==3.8.0");
	assert.equal(gdalPin.kind, "gis");
	assert.equal(gdalPin.install, true);
	assert.deepEqual(gdalPin.libraries, ["gdal"]);
	const apt = analyzeCommandText("apt-get install gdal-bin");
	assert.equal(apt.kind, "gis");
	assert.equal(apt.install, true);
	assert.deepEqual(apt.libraries, ["gdal"]);
	const maven = analyzeCommandText("mvn install org.geotools:gt-main");
	assert.equal(maven.kind, "gis");
	assert.equal(maven.install, true);
	assert.deepEqual(maven.libraries, ["geotools"]);
	const duck = analyzeCommandText('duckdb -c "INSTALL spatial"');
	assert.equal(duck.kind, "gis");
	assert.deepEqual(duck.libraries, ["duckdb-spatial"]);
	assert.equal(analyzeCommandText('duckdb -c "SELECT 1"').kind, "unrelated");
	assert.equal(analyzeCommandText("duckdb --version").kind, "probe");
	// Non-GIS installs stay unrelated and a typo package is no longer accepted.
	assert.equal(analyzeCommandText("pip install requests").kind, "unrelated");
	assert.equal(analyzeCommandText("npm install bruile").kind, "unrelated");
	assert.equal(analyzeCommandText("npm install brutile").kind, "gis");
});

test("wrapper depth is bounded and pathological segments fail safe", () => {
	const deep = [...Array(200).fill("sudo"), "gdalwarp"];
	assert.equal(commandOfSegment(deep), undefined);
	assert.doesNotThrow(() => isReadOnlySegment(commandOfSegment(deep)));
	assert.equal(analyzeCommandText(deep.join(" ") + " a b").kind, "probe");
	// A deep but valid chain within the bound still resolves.
	assert.equal(commandOfSegment(["sudo", "sudo", "gdalwarp"]).token, "gdalwarp");
	// Deeply nested shells stop recursing at the nesting bound.
	let nested = "gdalwarp a b";
	for (let index = 0; index < 12; index += 1) nested = "bash -c " + JSON.stringify(nested);
	assert.equal(analyzeCommandText(nested).kind, "probe");
	assert.equal(analyzeCommandText('bash -c "gdalwarp a b"').kind, "gis");
});
test("wrapper option parsing and remaining guard branches", () => {
	for (const text of ["sudo -E -- gdalwarp a b", "timeout -s KILL 10 gdalwarp a b", "timeout -- 10s gdalwarp a b", "time -o log.txt gdalwarp a b", "time -f %e gdalwarp a b", "time -p gdalwarp a b", "command -- gdalwarp a b", "command -p gdalwarp a b", "xargs -n 1 gdalwarp a b", "xargs -- gdalwarp a b"]) {
		assert.deepEqual(findGisBinaries(text).map((entry) => entry.name), ["gdalwarp"], text);
		assert.equal(analyzeCommandText(text).kind, "gis", text);
	}
	assert.deepEqual(findGisBinaries("sudo -u foo gdalwarp a b").map((entry) => entry.name), ["gdalwarp"]);
	// curl long flags that do not write stay read-only; unknown long flags do too.
	assert.equal(isReadOnlySegment(commandOfSegment(tokenizeCommand("curl --silent https://example.com").segments[0])), true);
	assert.equal(isReadOnlySegment(commandOfSegment(tokenizeCommand("curl --compressed https://example.com").segments[0])), true);
	// cmd skips leading flags before /c; shells without an inline script are unrelated.
	assert.equal(analyzeCommandText('cmd /d /c "gdalwarp in.tif out.tif"').kind, "gis");
	assert.equal(analyzeCommandText("bash script.sh").kind, "unrelated");
	assert.equal(analyzeCommandText('powershell -EncodedCommand Z2RhbHdhcnA=').kind, "unrelated");
	assert.equal(analyzeCommandText("pwsh -NoProfile -File run.ps1").kind, "unrelated");
	// docker compose run/exec forward the container command.
	const composeRun = analyzeCommandText("docker compose run --rm web gdalwarp in.tif out.tif");
	assert.equal(composeRun.kind, "gis");
	assert.deepEqual(composeRun.libraries, ["gdal"]);
	const composeExec = analyzeCommandText("docker compose exec web gdalwarp in.tif out.tif");
	assert.equal(composeExec.kind, "gis");
	assert.deepEqual(composeExec.libraries, ["gdal"]);
	// A spatial SQL statement outside a GIS recipe binary still lands in the SQL fallback.
	const sqliteSpatial = analyzeCommandText('sqlite3 db.sqlite "SELECT ST_IsValid(geom) FROM parcels"');
	assert.equal(sqliteSpatial.kind, "gis");
	assert.equal(sqliteSpatial.sql, true);
	assert.deepEqual(sqliteSpatial.libraries, ["postgis"]);
	assert.equal(analyzeCommandText('sqlite3 db.sqlite "SELECT 1"').kind, "unrelated");
});
