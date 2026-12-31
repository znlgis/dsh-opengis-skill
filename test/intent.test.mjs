import assert from "node:assert/strict";
import test from "node:test";
import { createIntentStore, isFollowUpQuestion, isShortContinue, normalizeTaskText, resolveLibraryName, sessionKeyOf, taskFingerprint } from "../lib/intent.js";

const agent = { id: "session-1", session: { id: "session-1", header: { origin: undefined } } };

test("task fingerprint is stable over normalized text", () => {
	assert.equal(taskFingerprint("把 Shapefile 转成 GeoPackage"), taskFingerprint("  把 shapefile 转成 geopackage。 "));
	assert.notEqual(taskFingerprint("把 Shapefile 转成 GeoPackage"), taskFingerprint("把 Shapefile 转成 GeoJSON"));
	assert.equal(taskFingerprint("   "), null);
	assert.equal(taskFingerprint(undefined), null);
	assert.equal(taskFingerprint(""), null);
	assert.match(taskFingerprint("abc"), /^[0-9a-f]{16}$/u);
	assert.equal(normalizeTaskText("  Hello   World！ "), "hello world");
	assert.equal(normalizeTaskText(undefined), "");
	assert.equal(normalizeTaskText(null), "");
	// Non-nullish falsy inputs are stringified rather than treated as absent.
	assert.equal(normalizeTaskText(0), "0");
	assert.equal(normalizeTaskText(false), "false");
	assert.equal(isShortContinue("继续"), true);
	assert.equal(isShortContinue("好的！"), true);
	assert.equal(isShortContinue("ok"), true);
	assert.equal(isShortContinue("继续，把结果导出来"), false);
	assert.equal(isShortContinue("为什么"), false);
	assert.equal(isShortContinue(""), false);
	assert.equal(isFollowUpQuestion("为什么选 GDAL？"), true);
	assert.equal(isFollowUpQuestion("what is the difference"), true);
	assert.equal(isFollowUpQuestion("用 GDAL 转换，为什么？"), false);
	assert.equal(isFollowUpQuestion("帮我转换"), false);
	assert.equal(isFollowUpQuestion(""), false);
});

test("session keys are derived from agent, session or string", () => {
	assert.equal(sessionKeyOf(agent), "session-1");
	assert.equal(sessionKeyOf({ id: "a" }), "a");
	assert.equal(sessionKeyOf({ sessionId: "b" }), "b");
	assert.equal(sessionKeyOf("c"), "c");
	assert.equal(sessionKeyOf(""), undefined);
	assert.equal(sessionKeyOf(null), undefined);
	assert.equal(sessionKeyOf({}), undefined);
	assert.equal(sessionKeyOf(42), undefined);
	assert.equal(resolveLibraryName("GDAL"), "gdal");
});

test("a confirmed plan is recorded per session and can be matched", () => {
	const store = createIntentStore({ now: () => 1000 });
	assert.equal(store.record(null, { task: "x", library: "gdal" }), undefined);
	const record = store.record(agent, { task: "把 shp 转 GPKG", library: "gdal", skill: "gdal", mode: "cli", binaries: { ogr2ogr: "C:/OSGeo4W/bin/ogr2ogr.exe" }, env: { GDAL_DATA: "C:/gdal" }, usage: "ogr2ogr -f GPKG out.gpkg in.shp", status: "confirmed", explicit: { library: null, usage: null } });
	assert.equal(record.session, "session-1");
	assert.equal(record.status, "confirmed");
	assert.equal(record.confirmedAt, new Date(1000).toISOString());
	assert.equal(record.taskFingerprint, taskFingerprint("把 shp 转 GPKG"));
	assert.equal(store.size, 1);
	assert.deepEqual(store.sessions(), ["session-1"]);
	assert.equal(store.get(agent), record);
	assert.equal(store.get("other"), undefined);
	assert.equal(store.get(undefined), undefined);
	assert.equal(store.matches(agent, { libraries: ["gdal"], binaries: ["ogr2ogr"] }).ok, true);
	assert.equal(store.matches(agent, { libraries: ["gdal"], binaries: [] }).reason, "confirmed");
	assert.equal(store.matches(agent, { libraries: ["qgis"], binaries: [] }).ok, false);
	assert.equal(store.matches(agent, { libraries: [], binaries: ["gdalwarp"] }).ok, false);
	assert.equal(store.matches(agent, { libraries: ["qgis"], binaries: ["ogr2ogr"] }).ok, false);
	assert.equal(store.matches("nope", { libraries: ["gdal"], binaries: [] }).reason, "no-confirmed-plan");
	// A direct plan records its status.
	const direct = store.record(agent, { task: "重投影", library: "gdal", skill: "gdal", binaries: {}, usage: "gdalwarp -t_srs EPSG:3857 in.tif out.tif", status: "direct" });
	assert.equal(direct.status, "direct");
	assert.equal(store.matches(agent, { libraries: [], binaries: ["gdalwarp"] }).reason, "direct");
	// A plan without usage does not crash matching.
	store.record(agent, { task: "x", library: "qgis", skill: "qgis-process", binaries: {}, usage: null });
	assert.equal(store.matches(agent, { libraries: ["qgis"], binaries: [] }).ok, true);
	assert.equal(store.clear(agent), true);
	assert.equal(store.clear(agent), false);
	assert.equal(store.clear(undefined), false);
	assert.equal(store.matches(agent, { libraries: ["gdal"], binaries: [] }).reason, "no-confirmed-plan");
});

test("new tasks, changed library/usage invalidate; short confirmations and follow-ups keep", () => {
	const store = createIntentStore();
	store.record(agent, { task: "把 shp 转 GPKG", library: "gdal", skill: "gdal", usage: "ogr2ogr -f GPKG out.gpkg in.shp", binaries: { ogr2ogr: "C:/ogr2ogr.exe" }, status: "confirmed" });
	assert.equal(store.noteUserMessage(undefined, "继续").reason, "no-session");
	assert.equal(store.noteUserMessage("other", "继续").reason, "no-plan");
	assert.deepEqual(store.noteUserMessage(agent, "好的").reason, "short-continue");
	assert.equal(store.get(agent) !== undefined, true);
	assert.equal(store.noteUserMessage(agent, "为什么选 GDAL？").reason, "follow-up");
	assert.equal(store.noteUserMessage(agent, "把 shp 转 GPKG").reason, "same-task");
	assert.equal(store.noteUserMessage(agent, "   ").reason, "empty-message");
	const changed = store.noteUserMessage(agent, "用 QGIS 做缓冲区");
	assert.equal(changed.kept, false);
	assert.equal(changed.reason, "library-changed");
	assert.equal(store.size, 0);
	store.record(agent, { task: "把 shp 转 GPKG", library: "gdal", skill: "gdal", usage: "ogr2ogr -f GPKG out.gpkg in.shp", binaries: {}, status: "confirmed" });
	const usageChanged = store.noteUserMessage(agent, "改成 gdalwarp -t_srs EPSG:3857 in.tif out.tif");
	assert.equal(usageChanged.reason, "usage-changed");
	store.record(agent, { task: "把 shp 转 GPKG", library: "gdal", skill: "gdal", usage: "ogr2ogr -f GPKG out.gpkg in.shp", binaries: {}, status: "confirmed" });
	const newTask = store.noteUserMessage(agent, "把 tif 镶嵌成一张大图");
	assert.equal(newTask.reason, "new-task");
	assert.equal(store.size, 0);
});

test("the store is bounded and old sessions are evicted", () => {
	const store = createIntentStore({ maxSessions: 2 });
	store.record("s1", { task: "a", library: "gdal" });
	store.record("s2", { task: "b", library: "gdal" });
	store.record("s3", { task: "c", library: "gdal" });
	assert.equal(store.size, 2);
	assert.deepEqual(store.sessions(), ["s2", "s3"]);
	assert.equal(store.get("s1"), undefined);
});