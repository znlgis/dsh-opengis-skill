import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	RULES,
	checkAdaptations,
	checkAssetQuality,
	checkAssets,
	checkBundlePatch,
	checkChangelog,
	checkCompatibility,
	checkFaq,
	checkFrontmatter,
	checkIcon,
	checkLinks,
	checkLocales,
	checkManifest,
	checkPackage,
	checkReadme,
	checkTaxonomy,
	createValidationContext,
	defaultLib,
	printSummary,
	readAdaptationText,
	runValidation,
	scanAssets,
	summaryOf
} from "../scripts/validate-checks.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = "C:\\repo";
const ASSETS = join(ROOT, "assets");
const ADAPTATIONS = join(ROOT, "adaptations");
const LOCALE = join(ROOT, "locale");

const VALID_PKG = {
	name: "@dsh-gis/dsh-opengis-skill",
	version: "0.5.2",
	description: "OpenGIS skill pack for DeepSeek Harness.",
	license: "MIT",
	main: "lib/index.js",
	types: "lib/index.d.ts",
	dsh: { bundle: { patch: "./cordis.patch.yml" } },
	files: [
		"client.js",
		"assets",
		"adaptations",
		"lib",
		"docs/DETAIL.md",
		"docs/compatibility.md",
		"cordis.patch.yml",
		"locale/*.json",
		"icon.svg",
		"upstream.json",
		"README.md",
		"THIRD_PARTY_NOTICES.md",
		"CHANGELOG.md",
		".editorconfig"
	],
	exports: {
		".": "./lib/index.js",
		"./client": "./client.js",
		"./skill-file": "./lib/skill-file.js",
		"./cordis.patch.yml": "./cordis.patch.yml",
		"./locale/*.json": "./locale/*.json",
		"./icon": "./icon.svg",
		"./package.json": "./package.json"
	},
	engines: { node: ">=22", dsh: ">=0.2.0-rc.2 <0.3.0-0" },
	scripts: {
		validate: "node scripts/validate-skills.mjs",
		test: "node --test",
		sync: "node scripts/sync-opengis-skills.mjs",
		"sync:check": "node scripts/sync-opengis-skills.mjs --check",
		"check:citations": "node scripts/check-citations.mjs",
		check: "npm run validate",
		prepublishOnly: "npm run check",
		diagnose: "node scripts/diagnose.mjs",
		"compat:report": "node scripts/compat-report.mjs"
	},
	publishConfig: { registry: "https://registry.npmjs.org/" }
};

function enoent(path) {
	const error = new Error("ENOENT: no such file or directory, open '" + path + "'");
	error.code = "ENOENT";
	return error;
}

function entry(name, type) {
	return { name, isFile: () => type === "file", isDirectory: () => type === "dir", isSymbolicLink: () => false };
}

function makeIo(files, dirs) {
	return {
		existsSync: (path) => files.has(path) || dirs.has(path),
		readFileSync: (path) => {
			if (files.has(path)) return files.get(path);
			throw enoent(path);
		},
		readdirSync: (path) => {
			if (dirs.has(path)) return dirs.get(path);
			throw enoent(path);
		},
		statSync: (path) => {
			if (files.has(path)) return { isFile: () => true, isDirectory: () => false };
			if (dirs.has(path)) return { isFile: () => false, isDirectory: () => true };
			return undefined;
		}
	};
}

function makeCtx(options) {
	options = options || {};
	const files = options.files || new Map();
	const dirs = options.dirs || new Map();
	const io = Object.assign(makeIo(files, dirs), options.io || {});
	const logs = [];
	const errorLogs = [];
	const ctx = createValidationContext({
		root: options.root || ROOT,
		io,
		lib: Object.assign({}, defaultLib, options.lib || {}),
		log: (line) => {
			logs.push(String(line));
		},
		errorLog: (line) => {
			errorLogs.push(String(line));
		}
	});
	return { ctx, files, dirs, io, logs, errorLogs };
}

function rule(id) {
	const found = RULES.find((item) => item.id === id);
	assert.ok(found, "unknown rule id: " + id);
	return found;
}

function assertRule(ctx, id) {
	const found = rule(id);
	const all = [...ctx.errors, ...ctx.warnings];
	if (found.match === "dynamic") {
		assert.ok(all.length > 0, id + ": expected at least one diagnostic");
		return;
	}
	assert.ok(
		all.some((message) => message.startsWith(found.message)),
		id + ": no diagnostic starts with " + JSON.stringify(found.message) + "; got " + JSON.stringify(all)
	);
}

function assertRules(ctx, ids) {
	for (const id of ids) assertRule(ctx, id);
}

function assertClean(ctx) {
	assert.deepEqual({ errors: ctx.errors, warnings: ctx.warnings }, { errors: [], warnings: [] });
}

function fileMap(pairs) {
	return new Map(pairs);
}

function dirMap(pairs) {
	return new Map(pairs);
}

test("checkPackage accepts the complete release manifest", () => {
	const { ctx } = makeCtx({ io: { existsSync: () => true } });
	checkPackage(ctx, VALID_PKG);
	assertClean(ctx);
});

test("checkPackage rejects broken metadata fields", () => {
	// rule: package-json-name-must-be-a-non
	// rule: package-json-version-must-be-a-semantic
	// rule: package-json-description-must-be-a-non
	// rule: package-json-license-must-be-mit
	// rule: package-json
	// rule: package-json-2
	// rule: package-json-dsh-bundle-patch-must-be
	// rule: package-json-files-must-be-an-array
	// rule: package-json-engines-node-must-be-a
	// rule: package-json-engines-dsh-must-be-a
	// rule: package-json-scripts-must-be-an-object
	// rule: package-json-publish-config-registry-is-not
	const { ctx } = makeCtx();
	checkPackage(ctx, {
		name: "",
		version: "1.0",
		description: "",
		license: "Apache-2.0",
		main: "",
		types: "types/none.d.ts",
		dsh: { bundle: { patch: "./wrong.yml" } },
		files: "not-an-array",
		exports: [],
		engines: { node: "latest", dsh: "~bad range" },
		scripts: 42,
		publishConfig: { registry: "https://example.com/" }
	});
	assertRules(ctx, [
		"package-json-name-must-be-a-non",
		"package-json-version-must-be-a-semantic",
		"package-json-description-must-be-a-non",
		"package-json-license-must-be-mit",
		"package-json",
		"package-json-2",
		"package-json-dsh-bundle-patch-must-be",
		"package-json-files-must-be-an-array",
		"package-json-engines-node-must-be-a",
		"package-json-engines-dsh-must-be-a",
		"package-json-scripts-must-be-an-object",
		"package-json-publish-config-registry-is-not"
	]);
	assert.ok(ctx.warnings.some((message) => message.startsWith("package.json: publishConfig.registry is not")));
});

test("checkPackage rejects non-object roots", () => {
	// rule: package-json-root-value-must-be-a
	const { ctx } = makeCtx();
	checkPackage(ctx, null);
	checkPackage(ctx, []);
	checkPackage(ctx, "text");
	assert.ok(ctx.errors.filter((message) => message === "package.json: root value must be a JSON object").length === 3);
});

test("checkPackage rejects incomplete publish lists, exports, engines and scripts", () => {
	// rule: package-json-files-must-include
	// rule: package-json-files-must-not-include
	// rule: package-json-exports-must-be-an-object
	// rule: package-json-exports-must-declare
	// rule: package-json-export
	// rule: package-json-scripts-must-define
	const { ctx } = makeCtx();
	checkPackage(
		ctx,
		Object.assign({}, VALID_PKG, {
			files: ["assets", "scripts/tool.mjs", "test/fixture.mjs"],
			exports: {
				".": "./lib/missing.js",
				"./client": "./client.js",
				"./skill-file": ["./lib/a.js", { import: "./lib/b.js" }],
				"./extra": 42,
				"./wild": "./lib/*.js",
				"./cordis.patch.yml": "./cordis.patch.yml",
				"./locale/*.json": "./locale/*.json",
				"./package.json": "./package.json"
			},
			engines: { node: ">=22 || <30", dsh: "* - x" },
			scripts: { validate: "node" }
		})
	);
	assertRules(ctx, [
		"package-json-files-must-include",
		"package-json-files-must-not-include",
		"package-json-exports-must-declare",
		"package-json-export"
	]);
	assert.ok(ctx.errors.some((message) => message.startsWith("package.json: scripts must define")));
	// A non-object exports value exercises the container branch.
	const second = makeCtx().ctx;
	checkPackage(second, Object.assign({}, VALID_PKG, { exports: "bad" }));
	assertRule(second, "package-json-exports-must-be-an-object");
	// A valid nested export target must not fail when the target exists.
	const third = makeCtx({ io: { existsSync: () => true } }).ctx;
	checkPackage(
		third,
		Object.assign({}, VALID_PKG, {
			exports: Object.assign({}, VALID_PKG.exports, {
				".": { types: "./lib/index.d.ts", default: "./lib/index.js" }
			})
		})
	);
	assertClean(third);
});

test("checkCompatibility rejects a missing evidence block and entry points", () => {
	// rule: scripts
	// rule: package-json-dsh-compatibility-must-be-an
	// rule: package-json-dsh-compatibility-verified-must-list
	// rule: package-json-dsh-compatibility
	// rule: package-json-dsh-compatibility-2
	// rule: package-json-dsh-compatibility-3
	// rule: package-json-dsh-compatibility-4
	// rule: package-json-dsh-compatibility-5
	// rule: package-json-dsh-compatibility-6
	// rule: package-json-dsh-compatibility-assumed-must-be
	// rule: package-json-dsh-compatibility-7
	// rule: package-json-dsh-compatibility-8
	// rule: package-json-dsh-compatibility-9
	const missing = makeCtx().ctx;
	checkCompatibility(missing, { dsh: {} });
	assertRule(missing, "scripts");
	assertRule(missing, "package-json-dsh-compatibility-must-be-an");

	const empty = makeCtx().ctx;
	checkCompatibility(empty, { dsh: { compatibility: { verified: [] } } });
	assertRule(empty, "package-json-dsh-compatibility-verified-must-list");

	const ctx = makeCtx().ctx;
	checkCompatibility(ctx, {
		dsh: {
			compatibility: {
				verified: [
					null,
					{ version: "1.0", date: "2026-13-99", result: "maybe", evidence: "" },
					{ version: "1.0.0", date: "2026-01-01", result: "pass", evidence: "test/missing.test.mjs" }
				],
				assumed: [null, { range: "nope", reason: "" }]
			}
		}
	});
	assertRules(ctx, [
		"package-json-dsh-compatibility",
		"package-json-dsh-compatibility-2",
		"package-json-dsh-compatibility-3",
		"package-json-dsh-compatibility-4",
		"package-json-dsh-compatibility-5",
		"package-json-dsh-compatibility-6",
		"package-json-dsh-compatibility-7",
		"package-json-dsh-compatibility-8",
		"package-json-dsh-compatibility-9"
	]);

	const assumed = makeCtx().ctx;
	checkCompatibility(assumed, { dsh: { compatibility: { verified: [{ version: "0.2.2-rc.5", date: "2026-11-24", result: "pass", evidence: "test/dsh-contract.test.mjs" }], assumed: "bad" } } });
	assertRule(assumed, "package-json-dsh-compatibility-assumed-must-be");
	// A real calendar check rejects a rolled-over date such as 2026-02-31; " - " alone is not a valid range.
	const calendar = makeCtx().ctx;
	checkCompatibility(calendar, { dsh: { compatibility: { verified: [{ version: "0.2.2-rc.5", date: "2026-02-31", result: "pass", evidence: "test/dsh-contract.test.mjs" }], assumed: [{ range: " - ", reason: "x" }] } } });
	assertRule(calendar, "package-json-dsh-compatibility-3");
	assertRule(calendar, "package-json-dsh-compatibility-8");
});

test("checkCompatibility checks the generated report evidence", () => {
	// rule: docs-compatibility-md
	// rule: docs-compatibility-md-2
	// rule: docs-compatibility-md-3
	const missing = makeCtx().ctx;
	checkCompatibility(missing, { dsh: { compatibility: { verified: [{ version: "0.2.2-rc.5", date: "2026-11-24", result: "pass", evidence: "test/dsh-contract.test.mjs" }] } } });
	assertRule(missing, "docs-compatibility-md");

	const unreadable = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("report"); } } }).ctx;
	checkCompatibility(unreadable, { dsh: { compatibility: { verified: [{ version: "0.2.2-rc.5", date: "2026-11-24", result: "pass", evidence: "test/dsh-contract.test.mjs" }] } } });
	assertRule(unreadable, "docs-compatibility-md-2");

	const markerless = makeCtx({ io: { existsSync: () => true, readFileSync: () => "# hand written\n" } }).ctx;
	checkCompatibility(markerless, { dsh: { compatibility: { verified: [{ version: "0.2.2-rc.5", date: "2026-11-24", result: "pass", evidence: "test/dsh-contract.test.mjs" }] } } });
	assertRule(markerless, "docs-compatibility-md-3");

	const valid = makeCtx({ io: { existsSync: () => true, readFileSync: () => "<!-- generated by npm run compat:report; do not edit by hand -->\n" } }).ctx;
	checkCompatibility(valid, { dsh: { compatibility: { verified: [{ version: "0.2.2-rc.5", date: "2026-11-24", result: "pass", evidence: "test/dsh-contract.test.mjs" }] } } });
	assertClean(valid);
});

test("checkBundlePatch validates the insert row line by line", () => {
	// rule: cordis-patch-yml-is-missing
	// rule: cordis-patch-yml
	// rule: cordis-patch-yml-missing-an-insert-row
	// rule: cordis-patch-yml-insert-row-is-missing
	// rule: cordis-patch-yml-insert-row-does-not
	const missing = makeCtx().ctx;
	checkBundlePatch(missing);
	assertRule(missing, "cordis-patch-yml-is-missing");

	const unreadable = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("patch"); } } }).ctx;
	checkBundlePatch(unreadable);
	assertRule(unreadable, "cordis-patch-yml");

	const noInsert = makeCtx({ files: fileMap([[join(ROOT, "cordis.patch.yml"), "plugins:\n  - name: x\n"]]), io: { existsSync: () => true } }).ctx;
	checkBundlePatch(noInsert);
	assertRule(noInsert, "cordis-patch-yml-missing-an-insert-row");

	const noId = makeCtx({ files: fileMap([[join(ROOT, "cordis.patch.yml"), "plugins:\n  - insert:\n      name: other\n"]]), io: { existsSync: () => true } }).ctx;
	noId.pkgName = VALID_PKG.name;
	checkBundlePatch(noId);
	assertRule(noId, "cordis-patch-yml-insert-row-is-missing");

	const wrongName = makeCtx({ files: fileMap([[join(ROOT, "cordis.patch.yml"), "plugins:\n  - insert:\n      id: row\n      name: someone-else\n"]]), io: { existsSync: () => true } }).ctx;
	wrongName.pkgName = VALID_PKG.name;
	checkBundlePatch(wrongName);
	assertRule(wrongName, "cordis-patch-yml-insert-row-does-not");

	const valid = makeCtx({ files: fileMap([[join(ROOT, "cordis.patch.yml"), "plugins:\n  - insert:\n      - id: row\n        name: \"" + VALID_PKG.name + "\"\n"]]), io: { existsSync: () => true } }).ctx;
	valid.pkgName = VALID_PKG.name;
	checkBundlePatch(valid);
	assertClean(valid);
});

test("checkIcon validates presence, size and SVG content", () => {
	// rule: icon-svg-is-missing
	// rule: icon-svg
	// rule: icon-svg-exceeds-the-256-ki-b
	// rule: icon-svg-does-not-contain-svg
	const missing = makeCtx().ctx;
	checkIcon(missing);
	assertRule(missing, "icon-svg-is-missing");

	const unreadable = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("icon"); } } }).ctx;
	checkIcon(unreadable);
	assertRule(unreadable, "icon-svg");

	const tooBig = makeCtx({ files: fileMap([[join(ROOT, "icon.svg"), Buffer.alloc(256 * 1024 + 1, 0x20)]]), io: { existsSync: () => true } }).ctx;
	checkIcon(tooBig);
	assertRule(tooBig, "icon-svg-exceeds-the-256-ki-b");

	const notSvg = makeCtx({ files: fileMap([[join(ROOT, "icon.svg"), Buffer.from("not an image")]]), io: { existsSync: () => true } }).ctx;
	checkIcon(notSvg);
	assertRule(notSvg, "icon-svg-does-not-contain-svg");

	const valid = makeCtx({ files: fileMap([[join(ROOT, "icon.svg"), Buffer.from("<svg xmlns=\"x\"></svg>")]]), io: { existsSync: () => true } }).ctx;
	checkIcon(valid);
	assertClean(valid);
});

test("checkLocales validates language ids, JSON roots and meta fields", () => {
	// rule: locale-directory-is-missing
	// rule: locale
	// rule: locale-2
	// rule: locale-3
	// rule: locale-4
	// rule: locale-5
	// rule: locale-6
	// rule: locale-7
	const missing = makeCtx().ctx;
	checkLocales(missing);
	assertRule(missing, "locale-directory-is-missing");

	const unreadable = makeCtx({ dirs: dirMap([[LOCALE, []]]), io: { readdirSync: () => { throw enoent("locale"); } } }).ctx;
	checkLocales(unreadable);
	assertRule(unreadable, "locale");

	const badNames = makeCtx({
		files: fileMap([
			[join(LOCALE, "en.json"), JSON.stringify({ meta: { title: "A", description: "B" } })],
			[join(LOCALE, "zh.json"), JSON.stringify({ meta: { title: "A", description: "B" } })]
		]),
		dirs: dirMap([[LOCALE, [entry("en.json", "file"), entry("zh.json", "file"), entry("bad name.json", "file"), entry("notes.txt", "file")]]])
	}).ctx;
	checkLocales(badNames);
	assertRule(badNames, "locale-2");

	const rootArray = makeCtx({
		files: fileMap([[join(LOCALE, "en.json"), "[]"], [join(LOCALE, "zh.json"), JSON.stringify({ meta: { title: "A", description: "B" } })]]),
		dirs: dirMap([[LOCALE, [entry("en.json", "file"), entry("zh.json", "file")]]])
	}).ctx;
	checkLocales(rootArray);
	assertRule(rootArray, "locale-3");

	const missingMeta = makeCtx({
		files: fileMap([[join(LOCALE, "en.json"), JSON.stringify({ meta: {} })], [join(LOCALE, "zh.json"), JSON.stringify({ meta: { title: "A", description: "B" } })]]),
		dirs: dirMap([[LOCALE, [entry("en.json", "file"), entry("zh.json", "file")]]])
	}).ctx;
	checkLocales(missingMeta);
	assertRules(missingMeta, ["locale-4", "locale-5"]);

	const invalidJson = makeCtx({
		files: fileMap([[join(LOCALE, "en.json"), "{bad json"], [join(LOCALE, "zh.json"), JSON.stringify({ meta: { title: "A", description: "B" } })]]),
		dirs: dirMap([[LOCALE, [entry("en.json", "file"), entry("zh.json", "file")]]])
	}).ctx;
	checkLocales(invalidJson);
	assert.ok(invalidJson.errors.some((message) => message.startsWith("locale/en.json: ")));

	const extraWarn = makeCtx({
		files: fileMap([
			[join(LOCALE, "en.json"), JSON.stringify({ meta: { title: "A", description: "B" } })],
			[join(LOCALE, "zh.json"), JSON.stringify({ meta: { title: "A", description: "B" } })],
			[join(LOCALE, "fr.json"), "[]"],
			[join(LOCALE, "es.json"), JSON.stringify({ meta: { title: "A" } })]
		]),
		dirs: dirMap([[LOCALE, [entry("en.json", "file"), entry("zh.json", "file"), entry("fr.json", "file"), entry("es.json", "file")]]])
	}).ctx;
	checkLocales(extraWarn);
	assertRules(extraWarn, ["locale-6", "locale-7"]);
});

const SKILL_FIXTURE = (name) => ({ name, path: join(ASSETS, name, "SKILL.md"), directory: join(ASSETS, name) });

test("checkReadme compares the generated sections with the asset catalog", () => {
	// rule: readme-md-missing
	// rule: readme-md
	// rule: readme-md-2
	// rule: readme-md-generated-skill-count-table-is
	const missing = makeCtx().ctx;
	checkReadme(missing);
	assertRule(missing, "readme-md-missing");

	const unreadable = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("readme"); } } }).ctx;
	checkReadme(unreadable);
	assertRule(unreadable, "readme-md");

	const broken = makeCtx({
		io: { existsSync: () => true, readFileSync: () => "text" },
		lib: { readGeneratedSections: () => { throw new Error("cannot regenerate README: generated section not found"); } }
	}).ctx;
	checkReadme(broken);
	assertRule(broken, "readme-md-2");

	const stale = makeCtx({
		io: { existsSync: () => true, readFileSync: () => "text" },
		lib: {
			readGeneratedSections: () => ({ count: "old", table: "old" }),
			readSkillCatalog: () => [],
			renderSkillCount: () => "new",
			renderSkillTable: () => "new"
		}
	}).ctx;
	checkReadme(stale);
	assertRule(stale, "readme-md-generated-skill-count-table-is");

	const catalogFailure = makeCtx({
		io: { existsSync: () => true, readFileSync: () => "text" },
		lib: { readGeneratedSections: () => ({ count: "", table: "" }), readSkillCatalog: () => { throw new Error("skill asset directory not found: assets"); } }
	}).ctx;
	checkReadme(catalogFailure);
	assertClean(catalogFailure);

	const fresh = makeCtx({
		io: { existsSync: () => true, readFileSync: () => "text" },
		lib: {
			readGeneratedSections: () => ({ count: "count", table: "table" }),
			readSkillCatalog: () => [],
			renderSkillCount: () => "count",
			renderSkillTable: () => "table"
		}
	}).ctx;
	checkReadme(fresh);
	assertClean(fresh);
});

test("checkAssets enumerates skill directories and catalogs them", () => {
	// rule: assets-directory-is-missing-run-npm-run
	// rule: assets
	// rule: assets-2
	// rule: assets-3
	// rule: check-assets-dynamic-message
	// rule: assets-4
	// rule: assets-duplicate-skill-name
	// rule: assets-read-skill-catalog-assets-root-does
	// rule: check-assets-dynamic-message-2
	const missing = makeCtx().ctx;
	assert.deepEqual(checkAssets(missing), []);
	assertRule(missing, "assets-directory-is-missing-run-npm-run");

	const unreadable = makeCtx({ dirs: dirMap([[ASSETS, []]]), io: { readdirSync: () => { throw enoent("assets"); } } }).ctx;
	checkAssets(unreadable);
	assertRule(unreadable, "assets");

	const ctx = makeCtx({
		files: fileMap([
			[join(ASSETS, "alpha", "SKILL.md"), "# alpha"],
			[join(ASSETS, "gamma", "SKILL.md"), "# gamma"],
			[join(ASSETS, "delta", "SKILL.md"), "# delta"]
		]),
		dirs: dirMap([
			[ASSETS, [entry("alpha", "dir"), entry("stray.txt", "file"), entry("beta", "dir"), entry("gamma", "dir"), entry("delta", "dir")]],
			[join(ASSETS, "alpha"), []],
			[join(ASSETS, "beta"), []],
			[join(ASSETS, "gamma"), []],
			[join(ASSETS, "delta"), []]
		]),
		lib: {
			readSkillEntry: (directory, expectedName) => {
				if (expectedName === "alpha") return SKILL_FIXTURE("alpha");
				if (expectedName === "gamma") throw new Error("assets/gamma/SKILL.md: name must be a string");
				return undefined;
			}
		}
	}).ctx;
	checkAssets(ctx);
	assertRules(ctx, ["assets-2", "assets-3", "check-assets-dynamic-message", "assets-4"]);

	const duplicate = makeCtx({
		files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), "# a"], [join(ASSETS, "beta", "SKILL.md"), "# b"]]),
		dirs: dirMap([[ASSETS, [entry("alpha", "dir"), entry("beta", "dir")]], [join(ASSETS, "alpha"), []], [join(ASSETS, "beta"), []]]),
		lib: { readSkillEntry: () => SKILL_FIXTURE("alpha") }
	}).ctx;
	checkAssets(duplicate);
	assertRule(duplicate, "assets-duplicate-skill-name");

	const mismatch = makeCtx({
		files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), "# a"]]),
		dirs: dirMap([[ASSETS, [entry("alpha", "dir")]], [join(ASSETS, "alpha"), []]]),
		lib: { readSkillEntry: () => SKILL_FIXTURE("alpha"), readSkillCatalog: () => [SKILL_FIXTURE("beta")] }
	}).ctx;
	checkAssets(mismatch);
	assertRule(mismatch, "assets-read-skill-catalog-assets-root-does");

	const catalogFailure = makeCtx({
		files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), "# a"]]),
		dirs: dirMap([[ASSETS, [entry("alpha", "dir")]], [join(ASSETS, "alpha"), []]]),
		lib: { readSkillEntry: () => SKILL_FIXTURE("alpha"), readSkillCatalog: () => { throw new Error("no skills found under assets"); } }
	}).ctx;
	checkAssets(catalogFailure);
	assertRule(catalogFailure, "check-assets-dynamic-message-2");

	const happy = makeCtx({
		files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), "# a"]]),
		dirs: dirMap([[ASSETS, [entry("alpha", "dir")]], [join(ASSETS, "alpha"), []]]),
		lib: { readSkillEntry: () => SKILL_FIXTURE("alpha"), readSkillCatalog: () => [SKILL_FIXTURE("alpha")] }
	}).ctx;
	assert.deepEqual(checkAssets(happy).map((skill) => skill.name), ["alpha"]);
	assertClean(happy);
});


test("checkFrontmatter enforces the six-field contract", () => {
	// rule: check-frontmatter-dynamic-message
	// rule: assets-5
	// rule: assets-6
	// rule: assets-7
	// rule: assets-8
	// rule: assets-9
	// rule: assets-10
	// rule: assets-11
	// rule: assets-12
	// rule: assets-13
	// rule: assets-14
	const unreadable = makeCtx({ io: { readFileSync: () => { throw enoent("SKILL.md"); } } }).ctx;
	checkFrontmatter(unreadable, [SKILL_FIXTURE("alpha")]);
	assertRule(unreadable, "check-frontmatter-dynamic-message");

	const parsed = new Map();
	parsed.set("alpha", {
		frontmatterFields: ["name", "tags"],
		license: "Apache-2.0",
		metadata: { category: "web", tags: "not-a-list" },
		description: "x".repeat(600) + "<>"
	});
	parsed.set("beta", { frontmatterFields: ["name"], license: "MIT", metadata: { category: "gis", tags: ["a", "b", "c", "d", "BAD TAG"] }, description: "Use when the duplicate fixture runs." });
	parsed.set("gamma", { frontmatterFields: ["name"], license: "MIT", metadata: { category: "gis", tags: ["a", "b", "c", "d", "e"] }, description: "Use when the duplicate fixture runs." });
	const lib = { parseSkillFile: (raw, path) => parsed.get(path.includes("alpha") ? "alpha" : path.includes("beta") ? "beta" : "gamma") };
	const ctx = makeCtx({ io: { existsSync: () => true, readFileSync: () => "# raw" }, lib }).ctx;
	checkFrontmatter(ctx, [SKILL_FIXTURE("alpha"), SKILL_FIXTURE("beta"), SKILL_FIXTURE("gamma")]);
	assertRules(ctx, ["assets-5", "assets-6", "assets-7", "assets-8", "assets-9", "assets-10", "assets-11", "assets-12", "assets-13", "assets-14"]);

	const good = makeCtx({ io: { existsSync: () => true, readFileSync: () => "# raw" }, lib: { parseSkillFile: () => ({ frontmatterFields: ["name", "description", "license", "metadata"], license: "MIT", metadata: { category: "gis", tags: ["a", "b", "c", "d", "e"] }, description: "Use when everything is valid." }) } }).ctx;
	checkFrontmatter(good, [SKILL_FIXTURE("alpha")]);
	assertClean(good);
});

test("checkAssetQuality and checkFaq flag editorial regressions", () => {
	// rule: assets-15
	// rule: assets-16
	// rule: assets-17
	// rule: assets-18
	// rule: assets-19
	// rule: assets-20
	// rule: assets-21
	// rule: assets-22
	// rule: assets-23
	// rule: assets-24
	const longBody = Array.from({ length: 600 }, (item, index) => "line " + index).join("\n");
	const fenceBody = ["# Header", "```", "code", "```"].join("\n");
	const faqSix = ["## FAQ", "| q | a |", "| --- | --- |", "| q1 | a1 |", "| q2 | a2 |", "| q3 | a3 |", "| q4 | a4 |", "| q5 | a5 |", "| q6 | a6 |"].join("\n");
	const faqThin = ["## FAQ", "| q | a |", "| --- | --- |", "| q1 | a1 |"].join("\n");
	const gammaBody = ["# Gamma", "See reference/orphan.md for details.", "```bash", "echo ok", "```", faqSix].join("\n");
	const files = fileMap([
		[join(ASSETS, "beta", "SKILL.md"), longBody + "\n" + fenceBody],
		[join(ASSETS, "gamma", "SKILL.md"), gammaBody],
		[join(ASSETS, "gamma", "reference", "orphan.md"), "# Orphan\n\nnever linked\n"],
		[join(ASSETS, "gamma", "reference", "toc.md"), Array.from({ length: 120 }, (item, index) => "row " + index).join("\n")]
	]);
	const dirs = dirMap([
		[join(ASSETS, "gamma", "reference"), [entry("orphan.md", "file"), entry("toc.md", "file"), entry("broken.md", "file")]]
	]);
	const ctx = makeCtx({ files, dirs }).ctx;
	checkAssetQuality(ctx, [SKILL_FIXTURE("alpha"), SKILL_FIXTURE("beta"), SKILL_FIXTURE("gamma")]);
	assertRules(ctx, ["assets-15", "assets-16", "assets-17", "assets-18", "assets-19", "assets-20", "assets-21", "assets-22"]);

	const noFaq = makeCtx().ctx;
	checkFaq(noFaq, "assets/alpha", ["# Alpha"]);
	assertRule(noFaq, "assets-23");

	const thinFaq = makeCtx().ctx;
	checkFaq(thinFaq, "assets/alpha", faqThin.split("\n").concat(["## Next"]));
	assertRule(thinFaq, "assets-24");

	const validBody = ["# Epsilon", "截至 2026-11", "", "## " + String.fromCharCode(0x5e38, 0x89c1, 0x95ee, 0x9898), "| q | a |", "| --- | --- |", "| q1 | a1 |", "| q2 | a2 |", "| q3 | a3 |", "| q4 | a4 |", "| q5 | a5 |", "| q6 | a6 |"].join("\n");
	const valid = makeCtx({ files: fileMap([[join(ASSETS, "epsilon", "SKILL.md"), validBody + "\n"]]) }).ctx;
	checkAssetQuality(valid, [SKILL_FIXTURE("epsilon")]);
	assertClean(valid);
});

test("checkLinks validates asset and repository Markdown links", () => {
	// rule: assets-25
	// rule: check-links-dynamic-message
	// rule: check-links-dynamic-message-2
	// rule: third-party-notices-md
	// rule: check-links-dynamic-message-3
	// rule: check-links-dynamic-message-4
	const listFailure = makeCtx({ dirs: dirMap([[ASSETS, []]]), lib: { listFiles: () => { throw new Error("refusing to follow symbolic link: assets/x"); } } }).ctx;
	checkLinks(listFailure);
	assertRule(listFailure, "assets-25");

	const unreadable = makeCtx({ dirs: dirMap([[ASSETS, []]]), lib: { listFiles: () => ["a.md", "notes.txt"] } }).ctx;
	checkLinks(unreadable);
	assertRule(unreadable, "check-links-dynamic-message");

	const brokenLink = makeCtx({
		dirs: dirMap([[ASSETS, []]]),
		io: { existsSync: () => true, readFileSync: () => "# doc" },
		lib: { listFiles: () => ["a.md"], findMarkdownLinkProblems: () => ["assets/a.md: broken link other.md"] }
	}).ctx;
	checkLinks(brokenLink);
	assertRule(brokenLink, "check-links-dynamic-message-2");

	const missingThirdParty = makeCtx().ctx;
	checkLinks(missingThirdParty);
	assertRule(missingThirdParty, "third-party-notices-md");

	const repoReadFailure = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("README.md"); } } }).ctx;
	checkLinks(repoReadFailure);
	assertRule(repoReadFailure, "check-links-dynamic-message-3");

	const repoLinkProblem = makeCtx({
		io: { existsSync: () => true, readFileSync: () => "# doc" },
		lib: { listFiles: () => [], findMarkdownLinkProblems: () => ["README.md: broken link missing.md"] }
	}).ctx;
	checkLinks(repoLinkProblem);
	assertRule(repoLinkProblem, "check-links-dynamic-message-4");
});

test("checkManifest validates the vendored integrity manifest", () => {
	// rule: upstream-json-is-missing-run-npm-run
	// rule: upstream-json-root-value-must-be-a
	// rule: upstream-json-schema-version-must-be-1
	// rule: upstream-json-hash-algorithm-must-be-sha256
	// rule: upstream-json-repository-must-be-a-non
	// rule: upstream-json-commit-is-missing-run-npm
	// rule: upstream-json-commit-must-be-a-40
	// rule: upstream-json-synced-at-is-not-a
	// rule: upstream-json-skills-must-be-an-array
	// rule: upstream-json-skill-count
	// rule: upstream-json-skills-do-not-match-the
	// rule: upstream-json-files-map-is-missing-run
	// rule: upstream-json-files-entry
	// rule: upstream-json-files-entry-2
	// rule: assets-26
	// rule: upstream-json-files-lists-missing-asset
	// rule: upstream-json-sha-256-mismatch-for-assets
	// rule: upstream-json-assets
	const manifestPath = join(ROOT, "upstream.json");
	const skills = [{ name: "alpha" }];

	const missing = makeCtx().ctx;
	checkManifest(missing, skills);
	assertRule(missing, "upstream-json-is-missing-run-npm-run");

	const invalidJson = makeCtx({ files: fileMap([[manifestPath, "{bad json"]]) }).ctx;
	checkManifest(invalidJson, skills);
	assert.ok(invalidJson.errors.some((message) => message.startsWith("upstream.json: ")));

	const nullRoot = makeCtx({ files: fileMap([[manifestPath, "null"]]) }).ctx;
	checkManifest(nullRoot, skills);
	assertRule(nullRoot, "upstream-json-root-value-must-be-a");

	const wrong = makeCtx({ files: fileMap([[manifestPath, JSON.stringify({ schemaVersion: 2, hashAlgorithm: "md5", repository: "", syncedAt: "not-a-date", skills: "nope", files: null })]]) }).ctx;
	checkManifest(wrong, skills);
	assertRules(wrong, ["upstream-json-schema-version-must-be-1", "upstream-json-hash-algorithm-must-be-sha256", "upstream-json-repository-must-be-a-non", "upstream-json-commit-is-missing-run-npm", "upstream-json-synced-at-is-not-a", "upstream-json-skills-must-be-an-array", "upstream-json-files-map-is-missing-run"]);

	const badCommit = makeCtx({ files: fileMap([[manifestPath, JSON.stringify({ schemaVersion: 1, hashAlgorithm: "sha256", repository: "r", commit: "XYZ", syncedAt: "2026-01-01T00:00:00Z", skills: [], skillCount: 0, files: {} })]]) }).ctx;
	checkManifest(badCommit, skills);
	assertRule(badCommit, "upstream-json-commit-must-be-a-40");

	const mismatch = makeCtx({
		files: fileMap([[manifestPath, JSON.stringify({ schemaVersion: 1, hashAlgorithm: "sha256", repository: "repo", commit: "0".repeat(40), syncedAt: "2026-01-01T00:00:00Z", skills: ["beta"], skillCount: 2, files: { "gamma/one.md": "zz", "alpha/SKILL.md": "a".repeat(64), "alpha/missing.md": "b".repeat(64) } })]]),
		dirs: dirMap([[ASSETS, []]]),
		lib: { hashFiles: () => ({ "alpha/SKILL.md": "c".repeat(64), "alpha/extra.md": "d".repeat(64) }) }
	}).ctx;
	checkManifest(mismatch, skills);
	assertRules(mismatch, ["upstream-json-skill-count", "upstream-json-skills-do-not-match-the", "upstream-json-files-entry", "upstream-json-files-entry-2", "upstream-json-files-lists-missing-asset", "upstream-json-sha-256-mismatch-for-assets", "upstream-json-assets"]);

	const hashFailure = makeCtx({
		files: fileMap([[manifestPath, JSON.stringify({ schemaVersion: 1, hashAlgorithm: "sha256", repository: "repo", commit: "0".repeat(40), syncedAt: "2026-01-01T00:00:00Z", skills: ["alpha"], skillCount: 1, files: {} })]]),
		dirs: dirMap([[ASSETS, []]]),
		lib: { hashFiles: () => { throw new Error("cannot hash assets"); } }
	}).ctx;
	checkManifest(hashFailure, skills);
	assertRule(hashFailure, "assets-26");

	const assetsMissing = makeCtx({ files: fileMap([[manifestPath, JSON.stringify({ schemaVersion: 1, hashAlgorithm: "sha256", repository: "repo", commit: "0".repeat(40), syncedAt: "2026-01-01T00:00:00Z", skills: ["alpha"], skillCount: 1, files: {} })]]) }).ctx;
	checkManifest(assetsMissing, skills);
	assertClean(assetsMissing);
});

test("scanAssets totals bytes and rejects CR bytes", () => {
	// rule: assets-27
	// rule: scan-assets-dynamic-message
	// rule: assets-28
	const listFailure = makeCtx({ dirs: dirMap([[ASSETS, []]]), lib: { listFiles: () => { throw new Error("unsupported file type: assets/x"); } } }).ctx;
	scanAssets(listFailure);
	assertRule(listFailure, "assets-27");

	const ctx = makeCtx({
		dirs: dirMap([[ASSETS, []]]),
		files: fileMap([[join(ASSETS, "crlf.txt"), Buffer.from("one\r\ntwo")], [join(ASSETS, "binary.bin"), Buffer.from([0x00, 0x0d])]]),
		lib: { listFiles: () => ["crlf.txt", "binary.bin", "gone.txt"] }
	}).ctx;
	scanAssets(ctx);
	assertRule(ctx, "scan-assets-dynamic-message");
	assertRule(ctx, "assets-28");
	assert.equal(ctx.counters.assetFileCount, 3);
	assert.ok(ctx.counters.assetBytes > 0);

	const text = makeCtx({ io: { existsSync: () => true, readFileSync: () => "a\r\nb\r\n" } });
	assert.equal(readAdaptationText(text.ctx, join(ROOT, "x.md")), "a\nb");
});

test("checkAdaptations validates the DSH guidance layer", () => {
	// rule: adaptations-directory-is-missing-the-dsh-guidance
	// rule: adaptations
	// rule: adaptations-common-md-the-shared-dsh-guidance
	// rule: adaptations-common-md
	// rule: check-adaptations-dynamic-message
	// rule: adaptations-common-md-must-not-carry-a
	// rule: adaptations-2
	// rule: adaptations-3
	// rule: check-adaptations-dynamic-message-2
	// rule: check-adaptations-dynamic-message-3
	// rule: check-adaptations-dynamic-message-4
	// rule: adaptations-4
	const missing = makeCtx().ctx;
	checkAdaptations(missing, []);
	assertRule(missing, "adaptations-directory-is-missing-the-dsh-guidance");

	const unreadable = makeCtx({ dirs: dirMap([[ADAPTATIONS, []]]), io: { readdirSync: () => { throw enoent("adaptations"); } } }).ctx;
	checkAdaptations(unreadable, []);
	assertRule(unreadable, "adaptations");

	const noCommon = makeCtx({ dirs: dirMap([[ADAPTATIONS, []]]), lib: { listAdaptations: () => [] } }).ctx;
	checkAdaptations(noCommon, []);
	assertRule(noCommon, "adaptations-common-md-the-shared-dsh-guidance");

	const commonUnreadable = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("common.md"); } }, lib: { listAdaptations: () => [] } }).ctx;
	checkAdaptations(commonUnreadable, []);
	assertRule(commonUnreadable, "adaptations-common-md");

	const commonProblems = makeCtx({
		io: { existsSync: () => true, readFileSync: () => "common text" },
		lib: { listAdaptations: () => [], commonProblems: () => ["adaptations/common.md: too short"], relativeMarkdownLinks: () => ["other.md"] }
	}).ctx;
	checkAdaptations(commonProblems, []);
	assertRules(commonProblems, ["check-adaptations-dynamic-message", "adaptations-common-md-must-not-carry-a"]);

	const missingGuidance = makeCtx({ dirs: dirMap([[ADAPTATIONS, []]]), lib: { listAdaptations: () => [] } }).ctx;
	checkAdaptations(missingGuidance, [SKILL_FIXTURE("alpha")]);
	assertRule(missingGuidance, "adaptations-2");

	const orphan = makeCtx({ io: { existsSync: () => true, readFileSync: () => "common text" }, lib: { listAdaptations: () => ["common", "beta"] } }).ctx;
	checkAdaptations(orphan, [SKILL_FIXTURE("alpha")]);
	assertRules(orphan, ["adaptations-2", "adaptations-3"]);

	const adaptationUnreadable = makeCtx({
		io: { existsSync: () => true, readFileSync: (path) => { if (path.endsWith("common.md")) return "common text"; throw enoent(path); } },
		lib: { listAdaptations: () => ["common", "alpha"] }
	}).ctx;
	checkAdaptations(adaptationUnreadable, [SKILL_FIXTURE("alpha")]);
	assertRule(adaptationUnreadable, "check-adaptations-dynamic-message-2");

	const guidanceProblems = makeCtx({
		files: fileMap([[join(ADAPTATIONS, "common.md"), "common text"], [join(ADAPTATIONS, "alpha.md"), "## DeepSeek Harness cites reference/missing.md"]]),
		lib: { listAdaptations: () => ["common", "alpha"], commonProblems: () => [], adaptationProblems: () => ["adaptations/alpha.md: too short"], findMarkdownLinkProblems: () => ["adaptations/alpha.md: broken link"] }
	}).ctx;
	checkAdaptations(guidanceProblems, [SKILL_FIXTURE("alpha")]);
	assertRules(guidanceProblems, ["check-adaptations-dynamic-message-3", "check-adaptations-dynamic-message-4", "adaptations-4"]);

	const valid = makeCtx({
		files: fileMap([[join(ADAPTATIONS, "common.md"), "common text"], [join(ADAPTATIONS, "alpha.md"), "## DeepSeek Harness cites reference/ok.md"], [join(ASSETS, "alpha", "reference", "ok.md"), "# ok"]]),
		dirs: dirMap([[ADAPTATIONS, []]]),
		lib: { listAdaptations: () => ["common", "alpha"], commonProblems: () => [], adaptationProblems: () => [], findMarkdownLinkProblems: () => [], relativeMarkdownLinks: () => [] }
	}).ctx;
	checkAdaptations(valid, [SKILL_FIXTURE("alpha")]);
	assertClean(valid);
	assert.equal(valid.counters.adaptationFileCount, 1);
});

test("checkTaxonomy and checkChangelog surface non-blocking findings", () => {
	// rule: check-taxonomy-dynamic-message
	// rule: changelog-md-is-missing
	// rule: check-changelog-dynamic-message
	// rule: changelog-md-no-section-for-version
	const taxonomy = makeCtx({ lib: { taxonomyProblems: () => ["lib/taxonomy.js: alpha has no group"] } }).ctx;
	checkTaxonomy(taxonomy, [SKILL_FIXTURE("alpha")]);
	assertRule(taxonomy, "check-taxonomy-dynamic-message");

	const missing = makeCtx().ctx;
	checkChangelog(missing);
	assertRule(missing, "changelog-md-is-missing");

	const unreadable = makeCtx({ io: { existsSync: () => true, readFileSync: () => { throw enoent("CHANGELOG.md"); } } }).ctx;
	unreadable.pkg = { version: "0.5.2" };
	checkChangelog(unreadable);
	assertRule(unreadable, "check-changelog-dynamic-message");

	const noSection = makeCtx({ files: fileMap([[join(ROOT, "CHANGELOG.md"), "# Changelog\n"]]) }).ctx;
	noSection.pkg = { version: "9.9.9" };
	checkChangelog(noSection);
	assertRule(noSection, "changelog-md-no-section-for-version");

	const noVersion = makeCtx({ files: fileMap([[join(ROOT, "CHANGELOG.md"), "# Changelog\n"]]) }).ctx;
	noVersion.pkg = {};
	checkChangelog(noVersion);
	assertClean(noVersion);

	const present = makeCtx({ files: fileMap([[join(ROOT, "CHANGELOG.md"), "## [0.5.2]\n"]]) }).ctx;
	present.pkg = { version: "0.5.2" };
	checkChangelog(present);
	assertClean(present);
});

test("summaryOf and printSummary report the catalog and exit code", () => {
	const { ctx, logs, errorLogs } = makeCtx();
	ctx.counters.assetFileCount = 3;
	ctx.counters.adaptationFileCount = 2;
	ctx.counters.assetBytes = 4096;
	ctx.warn("first warning");
	ctx.error("first error");
	const summary = summaryOf(ctx, [{ name: "alpha", description: "Use when testing." }]);
	assert.equal(summary.skills, 1);
	assert.equal(summary.assetFiles, 3);
	assert.equal(summary.adaptations, 2);
	assert.equal(summary.assetBytes, 4096);
	assert.equal(summary.tokens, Math.ceil((5 + 18) / 4));
	assert.equal(summary.exitCode, 1);
	const returned = printSummary(ctx, [{ name: "alpha", description: "Use when testing." }]);
	assert.deepEqual(returned, summary);
	assert.equal(logs[0], "  warning: first warning");
	assert.equal(errorLogs[0], "  error: first error");
	assert.match(logs[1], /^validate-skills: 1 skills, 3 asset files, 2 DSH adaptations, 4096 asset bytes, catalog 22 chars \(~6 tokens\), 1 error\(s\), 1 warning\(s\)$/);

	const clean = makeCtx();
	const cleanSummary = printSummary(clean.ctx, []);
	assert.equal(cleanSummary.exitCode, 0);
	assert.equal(clean.logs.length, 1);
});

test("createValidationContext derives every path from the root", () => {
	assert.throws(() => createValidationContext(), TypeError);
	const ctx = createValidationContext({ root: ROOT });
	assert.equal(ctx.assetsRoot, join(ROOT, "assets"));
	assert.equal(ctx.packageFile, join(ROOT, "package.json"));
	assert.equal(ctx.patchFile, join(ROOT, "cordis.patch.yml"));
	assert.equal(ctx.iconFile, join(ROOT, "icon.svg"));
	assert.equal(ctx.localeDirectory, join(ROOT, "locale"));
	assert.equal(ctx.adaptationRoot, join(ROOT, "adaptations"));
	assert.equal(ctx.readmeFile, join(ROOT, "README.md"));
	assert.equal(ctx.manifestFile, join(ROOT, "upstream.json"));
	const broken = makeCtx({ files: fileMap([[join(ROOT, "package.json"), "{bad"]]) }).ctx;
	assert.equal(broken.readPackage(), undefined);
	assert.equal(broken.errors.length, 1);
	const noname = makeCtx({ files: fileMap([[join(ROOT, "package.json"), JSON.stringify({ version: "1.0.0" })]]) }).ctx;
	assert.deepEqual(noname.readPackage(), { version: "1.0.0" });
	assert.equal(noname.pkgName, undefined);
});

test("runValidation passes on the real repository and prints one summary line", () => {
	const logs = [];
	const errorLogs = [];
	const ctx = createValidationContext({
		root: REPO_ROOT,
		log: (line) => { logs.push(String(line)); },
		errorLog: (line) => { errorLogs.push(String(line)); }
	});
	ctx.readPackage();
	const skills = runValidation(ctx);
	assert.equal(skills.length, 45);
	assert.deepEqual(ctx.errors, []);
	assert.deepEqual(ctx.warnings, []);
	assert.ok(ctx.counters.assetFileCount > 0);
	assert.equal(ctx.counters.adaptationFileCount, 45);
	printSummary(ctx, skills);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /^validate-skills: 45 skills, \d+ asset files, 45 DSH adaptations, \d+ asset bytes, catalog \d+ chars \(~\d+ tokens\), 0 error\(s\), 0 warning\(s\)$/);
	assert.deepEqual(errorLogs, []);
});


test("numeric thresholds are enforced exactly at their literal boundaries", () => {
  // rule: assets-5
  const tags = (count) => Array.from({ length: count }, (item, index) => "t" + String.fromCharCode(97 + index));
  const frontmatter = (description, tagList) => ({
    frontmatterFields: ["name", "description", "license", "metadata"],
    license: "MIT",
    metadata: { category: "gis", tags: tagList },
    description
  });
  const ctxFor = (description, tagList) => {
    const parsed = new Map([["alpha", frontmatter(description, tagList)]]);
    return makeCtx({
      files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), "# a"]]),
      dirs: dirMap([[ASSETS, [entry("alpha", "dir")]], [join(ASSETS, "alpha"), []]]),
      lib: { parseSkillFile: (raw, path) => parsed.get(path.includes("alpha") ? "alpha" : "missing") }
    }).ctx;
  };
  const maxDescription = "Use when " + "x".repeat(500 - "Use when ".length);
  const atLimit = ctxFor(maxDescription, tags(5));
  checkFrontmatter(atLimit, [SKILL_FIXTURE("alpha")]);
  assert.deepEqual(atLimit.errors, []);
  const pastLimit = ctxFor(maxDescription + "x", tags(5));
  checkFrontmatter(pastLimit, [SKILL_FIXTURE("alpha")]);
  assert.deepEqual(pastLimit.errors, ["assets/alpha/SKILL.md: description is 501 characters; the catalog budget is 500"]);

  for (const count of [5, 10]) {
    const ok = ctxFor("Use when tags are fine.", tags(count));
    checkFrontmatter(ok, [SKILL_FIXTURE("alpha")]);
    assert.deepEqual(ok.errors, []);
  }
  for (const count of [4, 11]) {
    const bad = ctxFor("Use when tags are fine.", tags(count));
    checkFrontmatter(bad, [SKILL_FIXTURE("alpha")]);
    assert.deepEqual(bad.errors, ["assets/alpha/SKILL.md: \"metadata.tags\" must list 5-10 tags, got " + JSON.stringify(tags(count))]);
  }

  const lineBody = (count) => Array.from({ length: count }, (item, index) => "line " + index).join("\n");
  const bodyCtx = (count) => makeCtx({ files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), lineBody(count)]]) }).ctx;
  const atLineLimit = bodyCtx(500);
  checkAssetQuality(atLineLimit, [SKILL_FIXTURE("alpha")]);
  assert.ok(atLineLimit.errors.every((message) => !message.includes("exceeds the 500-line")));
  const pastLineLimit = bodyCtx(501);
  checkAssetQuality(pastLineLimit, [SKILL_FIXTURE("alpha")]);
  assert.ok(pastLineLimit.errors.includes("assets/alpha/SKILL.md: 501 lines exceeds the 500-line progressive-disclosure limit"));

  const faq = (rows) => ["## 常见问题", "| q | a |", "| --- | --- |"].concat(Array.from({ length: rows }, (item, index) => "| q" + index + " | a" + index + " |"));
  const faqCtx = (rows) => makeCtx({ files: fileMap([[join(ASSETS, "alpha", "SKILL.md"), ["# A", "截至 2026-11", ""].concat(faq(rows)).join("\n")]]) }).ctx;
  const thin = faqCtx(4);
  checkAssetQuality(thin, [SKILL_FIXTURE("alpha")]);
  assert.ok(thin.warnings.includes("assets/alpha/SKILL.md: FAQ has 4 row(s), upstream asks for at least 5"));
  const enough = faqCtx(5);
  checkAssetQuality(enough, [SKILL_FIXTURE("alpha")]);
  assert.ok(enough.warnings.every((message) => !message.includes("FAQ has")));
});
