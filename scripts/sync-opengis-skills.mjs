#!/usr/bin/env node
/**
 * Synchronize the GIS skills of an opengis-skills checkout into `assets/`,
 * refresh `upstream.json`, and regenerate the marked README sections.
 *
 * Usage:
 *   node scripts/sync-opengis-skills.mjs [--from <path>] [--check] [--expected-commit <sha>] [--help]
 *
 * Options:
 *   --from <path>  opengis-skills checkout holding `gis/` (default:
 *                  OPENGIS_SKILLS_DIR, else ../opengis-skills next to this repo)
 *   --check        compare the vendored snapshot with the checkout without
 *                  writing; exits 1 on any drift
 *   --expected-commit <sha>
 *                  check mode only: validate provenance against this commit
 *                  instead of the upstream.json one (also accepted through
 *                  OPENGIS_SKILLS_EXPECTED_COMMIT); a mismatch fails the check
 *   --help         print this help
 *
 * Write mode copies one `gis/<name>/` directory per skill, normalizes text
 * files to LF so the vendored snapshot matches the upstream git blob on every
 * platform, prunes skill directories upstream removed, records the upstream
 * commit plus one SHA-256 digest per file in `upstream.json`, and regenerates
 * the README generated sections. `--from` must be the git checkout root itself:
 * a plain copy nested inside another repository is rejected so that a foreign
 * HEAD can never be recorded as provenance.
 * `--check` compares the full file set in both
 * directions (paths and canonical bytes), the generated README sections, and
 * the integrity manifest; syncedAt is ignored because a fresh sync would only
 * change that timestamp. Provenance normally means "the checkout HEAD equals
 * the commit recorded in upstream.json"; --expected-commit replaces that
 * expectation with an explicit commit so a pinned fixture checkout can be
 * validated without rewriting the manifest. Both modes reuse the runtime helpers in lib/ and need
 * no third-party dependency. Every output line is prefixed with
 * "sync-opengis-skills: ".
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	canonicalVendoredBytes,
	hashFiles,
	listFiles,
	readGeneratedSections,
	readSkillCatalog,
	replaceGeneratedSections,
	renderSkillCount,
	renderSkillTable
} from "../lib/catalog.js";

/** Prefix for every line printed by this script. */
const PREFIX = "sync-opengis-skills: ";

/** Upstream repository recorded in the integrity manifest. */
const REPOSITORY = "https://github.com/znlgis/opengis-skills";

/** Directory inside the upstream checkout that holds one skill per subdirectory. */
const SKILL_DIRECTORY = "gis";

/** A complete lowercase hexadecimal SHA-1 commit id. */
const COMMIT = /^[0-9a-f]{40}$/u;

/** Repository root: this script lives in <root>/scripts/. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The three repository paths sync reads and writes.
 *
 * Threaded explicitly so a unit test can exercise write mode against a
 * mkdtemp repository instead of the real working tree.
 *
 * @param base - the repository root.
 * @returns the absolute paths sync uses.
 */
export function pathsFor(base) {
	return {
		root: base,
		assetsRoot: join(base, "assets"),
		readmeFile: join(base, "README.md"),
		upstreamFile: join(base, "upstream.json")
	};
}

/** The real repository paths. */
const defaultPaths = pathsFor(root);

/** The usage block printed by --help and on a CLI error. */
const USAGE = [
	"usage: node scripts/sync-opengis-skills.mjs [--from <path>] [--check] [--expected-commit <sha>] [--help]",
	"  --from <path>  opengis-skills git checkout that contains gis/",
	"                 (default: OPENGIS_SKILLS_DIR, else ../opengis-skills)",
	"  --check        verify assets/, README.md, and upstream.json without writing",
	"  --expected-commit <sha>",
	"                 verify provenance against this commit instead of the",
	"                 upstream.json commit (also OPENGIS_SKILLS_EXPECTED_COMMIT;",
	"                 --check only; a mismatch fails the check)",
	"  --help         show this help"
];

/** Print the usage block. */
function printUsage() {
	for (const line of USAGE) console.log(PREFIX + line);
}

/**
 * Stop the run with one readable message.
 *
 * @param message - the reason, without the common prefix.
 * @throws always; the top-level handler prints the message and sets exit code 1.
 */
function fail(message) {
	throw new Error(message);
}

/**
 * Parse the command line strictly.
 *
 * @param argv - arguments after the script name.
 * @returns the parsed options, or an error message for a bad invocation.
 */
export function parseArguments(argv) {
	const options = { check: false, expectedCommit: undefined, from: undefined };
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--check") {
			options.check = true;
			continue;
		}
		if (argument === "--from") {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith("-")) return { error: "--from requires a path value" };
			options.from = value;
			index += 1;
			continue;
		}
		if (argument.startsWith("--from=")) {
			const value = argument.slice("--from=".length);
			if (value.length === 0) return { error: "--from requires a path value" };
			options.from = value;
			continue;
		}
		if (argument === "--expected-commit") {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith("-")) return { error: "--expected-commit requires a commit value" };
			options.expectedCommit = value;
			index += 1;
			continue;
		}
		if (argument.startsWith("--expected-commit=")) {
			const value = argument.slice("--expected-commit=".length);
			if (value.length === 0) return { error: "--expected-commit requires a commit value" };
			options.expectedCommit = value;
			continue;
		}
		return { error: 'unknown argument "' + argument + '"' };
	}
	if (options.expectedCommit !== undefined) {
		if (!options.check) return { error: "--expected-commit is only valid with --check" };
		if (!COMMIT.test(options.expectedCommit)) {
			return { error: "--expected-commit must be a 40-character lowercase hexadecimal SHA-1" };
		}
	}
	return { options };
}

/**
 * Resolve the upstream checkout directory.
 *
 * An explicit --from value and OPENGIS_SKILLS_DIR are resolved against the
 * working directory; the fallback is the sibling checkout next to this repo.
 *
 * @param value - the --from value, when present.
 * @returns the absolute checkout path.
 */
export function resolveFrom(value) {
	if (value !== undefined) return resolve(value);
	const environment = process.env.OPENGIS_SKILLS_DIR;
	if (environment !== undefined && environment.length > 0) return resolve(environment);
	return resolve(root, "..", "opengis-skills");
}

/**
 * Resolve the commit --check must find at the checkout HEAD: an explicit
 * --expected-commit wins over OPENGIS_SKILLS_EXPECTED_COMMIT, and an explicit
 * value must be a full SHA-1 so a truncated id can never silently match.
 *
 * @param value - the --expected-commit value, when present.
 * @returns the expected commit, or undefined to use the upstream.json commit.
 * @throws when an environment-provided expected commit is malformed.
 */
export function resolveExpectedCommit(value) {
	const environment = process.env.OPENGIS_SKILLS_EXPECTED_COMMIT;
	const expected = value ?? (environment !== undefined && environment.length > 0 ? environment : undefined);
	if (expected === undefined) return undefined;
	if (!COMMIT.test(expected)) {
		fail("expected commit must be a 40-character lowercase hexadecimal SHA-1: " + JSON.stringify(expected));
	}
	return expected;
}

/**
 * Read the upstream commit, but only when `from` is itself the git checkout
 * root. A plain copy nested inside another repository must never inherit that
 * repository's HEAD: recording it would forge the provenance in upstream.json
 * and poison the pinned CI sync check.
 *
 * @param from - the upstream checkout path.
 * @returns the 40-character commit id, or undefined when `from` is not a git checkout root.
 */
export function readGitCommit(from) {
	try {
		const checkout = realpathSync.native(from);
		const topLevel = realpathSync.native(execFileSync("git", ["-C", checkout, "rev-parse", "--show-toplevel"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"]
		}).trim());
		if (pathKey(topLevel) !== pathKey(checkout)) return undefined;
		const commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"]
		}).trim();
		return COMMIT.test(commit) ? commit : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Normalize one path for comparison, folding case on Windows.
 *
 * @param value - the path to compare.
 * @returns the resolved comparison key.
 */
function pathKey(value) {
	const normalized = resolve(value);
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Check that every skill directory under the upstream gis/ directory carries a
 * SKILL.md. readSkillCatalog() skips directories without one; sync must not,
 * because a renamed or mistyped upstream directory would otherwise silently
 * prune the corresponding vendored skill. Regular files at the gis/ root are
 * ignored: upstream keeps a category index there that is not a skill payload.
 *
 * @param sourceRoot - the upstream gis/ directory.
 * @returns one problem line per skill directory missing SKILL.md.
 */
export function checkSourceDirectory(sourceRoot) {
	const problems = [];
	for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		if (statSync(join(sourceRoot, entry.name, "SKILL.md"), { throwIfNoEntry: false })?.isFile() !== true) {
			problems.push(SKILL_DIRECTORY + "/" + entry.name + ": missing SKILL.md");
		}
	}
	return problems;
}

/**
 * Split one POSIX relative path into path components.
 *
 * @param relativePath - a path produced by listFiles(), always "/"-separated.
 * @returns the components consumed by join().
 */
export function pathParts(relativePath) {
	return relativePath.split("/");
}

/**
 * Read README.md and verify that both generated sections are present exactly
 * once. This runs before any mutation so a damaged README fails the sync before
 * assets/ is touched.
 *
 * @returns the current README text.
 */
export function readReadme(paths) {
	if (!existsSync(paths.readmeFile)) fail("README.md is missing; it must contain the skills:count and skills generated markers");
	const markdown = readFileSync(paths.readmeFile, "utf8");
	try {
		readGeneratedSections(markdown);
	} catch (cause) {
		fail("README.md: " + cause.message);
	}
	return markdown;
}

/**
 * Remove everything under assets/ that the source catalog does not describe:
 * skill directories upstream removed, and stray files at the assets root that
 * a vendored snapshot must never carry.
 *
 * @param skillNames - the source skill names.
 * @returns the removed entry names, sorted.
 */
export function pruneAssets(skillNames, paths) {
	const pruned = [];
	if (!existsSync(paths.assetsRoot)) return pruned;
	const resolvedAssetsRoot = resolve(paths.assetsRoot);
	for (const entry of readdirSync(paths.assetsRoot, { withFileTypes: true })) {
		if (entry.isDirectory() && skillNames.has(entry.name)) continue;
		const target = resolve(paths.assetsRoot, entry.name);
		if (!target.startsWith(resolvedAssetsRoot + sep)) fail("refusing to remove a path outside assets/: " + target);
		rmSync(target, { recursive: true, force: true });
		pruned.push(entry.name);
	}
	return pruned.sort();
}

/**
 * Copy one source skill directory verbatim, normalizing text to LF.
 *
 * @param sourceDirectory - the upstream skill directory.
 * @param targetDirectory - the asset directory to replace.
 */
export function copySkillDirectory(sourceDirectory, targetDirectory) {
	mkdirSync(targetDirectory, { recursive: true });
	for (const relativePath of listFiles(sourceDirectory)) {
		const components = pathParts(relativePath);
		const targetPath = join(targetDirectory, ...components);
		mkdirSync(dirname(targetPath), { recursive: true });
		writeFileSync(targetPath, canonicalVendoredBytes(readFileSync(join(sourceDirectory, ...components))));
	}
}

/**
 * Compare one source skill with its vendored copy in both directions.
 *
 * @param skill - the source catalog entry.
 * @returns one problem line per missing, extra, or modified file.
 */
export function compareSkill(skill, paths) {
	const label = "assets/" + skill.name;
	const targetDirectory = join(paths.assetsRoot, skill.name);
	if (!existsSync(targetDirectory)) return [label + ": missing from assets/ (run npm run sync)"];
	let sourceFiles;
	let targetFiles;
	try {
		sourceFiles = listFiles(skill.directory);
		targetFiles = listFiles(targetDirectory);
	} catch (cause) {
		return [label + ": " + cause.message];
	}
	const sourceSet = new Set(sourceFiles);
	const targetSet = new Set(targetFiles);
	const problems = [];
	for (const relativePath of sourceFiles) {
		if (!targetSet.has(relativePath)) problems.push(label + ": missing file " + relativePath);
	}
	for (const relativePath of targetFiles) {
		if (!sourceSet.has(relativePath)) problems.push(label + ": unexpected file " + relativePath);
	}
	for (const relativePath of sourceFiles) {
		if (!targetSet.has(relativePath)) continue;
		const components = pathParts(relativePath);
		try {
			const sourceBytes = canonicalVendoredBytes(readFileSync(join(skill.directory, ...components)));
			const targetBytes = readFileSync(join(targetDirectory, ...components));
			if (!sourceBytes.equals(targetBytes)) problems.push(label + ": file " + relativePath + " differs from upstream");
		} catch (cause) {
			problems.push(label + ": " + cause.message);
		}
	}
	return problems;
}

/**
 * Verify the generated README sections against the source catalog.
 *
 * @param skills - the source catalog.
 * @returns one problem line per damaged or outdated section.
 */
export function checkReadme(skills, paths = defaultPaths) {
	if (!existsSync(paths.readmeFile)) return ["README.md: missing; it must contain the skills:count and skills generated markers"];
	const markdown = readFileSync(paths.readmeFile, "utf8");
	let current;
	try {
		current = readGeneratedSections(markdown);
	} catch (cause) {
		return ["README.md: " + cause.message];
	}
	const problems = [];
	if (current.count !== renderSkillCount(skills)) problems.push("README.md: generated skill count section is out of date; run npm run sync");
	if (current.table !== renderSkillTable(skills)) problems.push("README.md: generated skill table section is out of date; run npm run sync");
	return problems;
}

/**
 * Read upstream.json without throwing.
 *
 * @returns either { manifest } or { error }.
 */
export function readManifest(paths) {
	if (!existsSync(paths.upstreamFile)) return { error: "upstream.json: missing; run npm run sync" };
	try {
		return { manifest: JSON.parse(readFileSync(paths.upstreamFile, "utf8")) };
	} catch (cause) {
		return { error: "upstream.json: invalid JSON: " + cause.message };
	}
}

/**
 * Compare the manifest file map with the vendored assets.
 *
 * @param files - the manifest files value.
 * @returns one problem line per missing, extra, or mismatched path.
 */
export function checkManifestFiles(files, paths = defaultPaths) {
	if (files === null || typeof files !== "object" || Array.isArray(files)) {
		return ["upstream.json: files map is missing; run npm run sync"];
	}
	if (!existsSync(paths.assetsRoot)) return [];
	let actual;
	try {
		actual = hashFiles(paths.assetsRoot);
	} catch (cause) {
		return ["assets/: " + cause.message];
	}
	const problems = [];
	for (const [relativePath, digest] of Object.entries(files)) {
		if (!Object.hasOwn(actual, relativePath)) problems.push("upstream.json: files lists missing asset " + relativePath + "; run npm run sync");
		else if (actual[relativePath] !== digest) problems.push("upstream.json: SHA-256 mismatch for assets/" + relativePath + "; run npm run sync");
	}
	for (const relativePath of Object.keys(actual)) {
		if (!Object.hasOwn(files, relativePath)) problems.push("upstream.json: assets/" + relativePath + " is not listed in the files map; run npm run sync");
	}
	return problems;
}

/**
 * Verify the whole integrity manifest; syncedAt is intentionally ignored.
 *
 * @param manifestResult - the result of readManifest().
 * @param skills - the source catalog.
 * @returns one problem line per schema or integrity error.
 */
export function checkManifest(manifestResult, skills, paths = defaultPaths) {
	if (manifestResult.error !== undefined) return [manifestResult.error];
	const manifest = manifestResult.manifest;
	if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) return ["upstream.json: root value must be a JSON object"];
	const problems = [];
	if (manifest.schemaVersion !== 1) problems.push("upstream.json: schemaVersion must be 1");
	if (manifest.hashAlgorithm !== "sha256") problems.push('upstream.json: hashAlgorithm must be "sha256"');
	if (typeof manifest.repository !== "string" || manifest.repository.length === 0) {
		problems.push("upstream.json: repository must be a non-empty string");
	} else if (manifest.repository !== REPOSITORY) {
		problems.push("upstream.json: repository must be " + REPOSITORY);
	}
	if (manifest.commit !== undefined && !COMMIT.test(manifest.commit)) {
		problems.push("upstream.json: commit must be a 40-character lowercase hexadecimal SHA-1");
	}
	if (manifest.skillCount !== skills.length) {
		problems.push("upstream.json: skillCount " + JSON.stringify(manifest.skillCount) + " does not match the " + skills.length + " skills in the source catalog");
	}
	const expectedNames = skills.map((skill) => skill.name);
	if (!Array.isArray(manifest.skills) || manifest.skills.length !== expectedNames.length || manifest.skills.some((name, index) => name !== expectedNames[index])) {
		problems.push("upstream.json: skills do not match the source catalog; run npm run sync");
	}
	problems.push(...checkManifestFiles(manifest.files, paths));
	return problems;
}

/**
 * Write one text file atomically: write a sibling temporary file in the same
 * directory and rename it over the target, so an interrupted write can never
 * leave a half-written upstream.json or README.md. The temporary file is
 * removed when the rename fails.
 *
 * @param file - absolute destination path.
 * @param text - complete file content.
 */
export function writeFileAtomic(file, text) {
	const temporary = file + ".tmp-" + process.pid;
	try {
		writeFileSync(temporary, text);
		renameSync(temporary, file);
	} catch (cause) {
		try {
			rmSync(temporary, { force: true });
		} catch {
			// The cleanup failure must not hide the original write error.
		}
		throw cause;
	}
}

/**
 * Write mode: prune, copy, refresh the manifest and the README.
 *
 * @param from - the upstream checkout path.
 * @param skills - the source catalog, sorted by skill name.
 * @returns the process exit code.
 */
export function runSync(from, skills, paths = defaultPaths) {
	const markdown = readReadme(paths);
	const commit = readGitCommit(from);
	if (commit === undefined) {
		fail("not a git checkout root: " + from + "; sync records the upstream commit, so --from must name the opengis-skills git clone");
	}
	mkdirSync(paths.assetsRoot, { recursive: true });
	const skillNames = new Set(skills.map((skill) => skill.name));
	const pruned = pruneAssets(skillNames, paths);
	for (const skill of skills) {
		const targetDirectory = resolve(paths.assetsRoot, skill.name);
		if (!targetDirectory.startsWith(resolve(paths.assetsRoot) + sep)) fail("refusing to write outside assets/: " + targetDirectory);
		rmSync(targetDirectory, { recursive: true, force: true });
		copySkillDirectory(skill.directory, targetDirectory);
	}
	const files = hashFiles(paths.assetsRoot);
	const manifest = {
		schemaVersion: 1,
		repository: REPOSITORY,
		commit,
		syncedAt: new Date().toISOString(),
		hashAlgorithm: "sha256",
		skillCount: skills.length,
		skills: skills.map((skill) => skill.name),
		files
	};
	writeFileAtomic(paths.upstreamFile, JSON.stringify(manifest, null, 2) + "\n");
	writeFileAtomic(paths.readmeFile, replaceGeneratedSections(markdown, skills));
	const suffix = " @ " + commit.slice(0, 7);
	console.log(PREFIX + "synced " + skills.length + " skills from " + from + suffix);
	console.log(PREFIX + "  files: " + Object.keys(files).length);
	console.log(PREFIX + "  pruned: " + (pruned.length === 0 ? "none" : pruned.join(", ")));
	return 0;
}

/**
 * Check mode: compare assets/, README.md, and upstream.json with the checkout.
 *
 * Provenance follows upstream.json by default. An explicit expected commit
 * (--expected-commit or OPENGIS_SKILLS_EXPECTED_COMMIT) overrides it, and an
 * unverifiable or differing HEAD then becomes a problem instead of a warning,
 * so a pinned fixture checkout can fail the check without rewriting the
 * manifest.
 *
 * @param from - the upstream checkout path.
 * @param skills - the source catalog, sorted by skill name.
 * @param expectedCommit - the commit HEAD must match, when explicitly pinned.
 * @returns the process exit code.
 */
export function runCheck(from, skills, expectedCommit, paths = defaultPaths) {
	const problems = [];
	const sourceNames = new Set(skills.map((skill) => skill.name));
	if (!existsSync(paths.assetsRoot)) {
		problems.push("assets/: missing; run npm run sync");
	} else {
		let assetEntries = [];
		try {
			assetEntries = readdirSync(paths.assetsRoot, { withFileTypes: true });
		} catch (cause) {
			problems.push("assets/: " + cause.message);
		}
		for (const entry of assetEntries) {
			if (entry.isDirectory()) {
				if (!sourceNames.has(entry.name)) problems.push("assets/" + entry.name + ": no longer exists in the source catalog; run npm run sync");
			} else {
				problems.push("assets/" + entry.name + ": unexpected file at the assets root; run npm run sync");
			}
		}
		for (const skill of skills) problems.push(...compareSkill(skill, paths));
	}
	problems.push(...checkReadme(skills, paths));
	const manifestResult = readManifest(paths);
	problems.push(...checkManifest(manifestResult, skills, paths));
	const recordedCommit = manifestResult.manifest !== null && typeof manifestResult.manifest === "object" && typeof manifestResult.manifest.commit === "string"
		? manifestResult.manifest.commit
		: undefined;
	const pinnedCommit = expectedCommit ?? recordedCommit;
	if (pinnedCommit !== undefined) {
		const head = readGitCommit(from);
		if (head === undefined) {
			if (expectedCommit === undefined) {
				console.warn(PREFIX + "warning: cannot verify the upstream commit; " + from + " is not a git checkout root");
			} else {
				problems.push("cannot verify the expected commit " + expectedCommit + ": " + from + " is not a git checkout root");
			}
		} else if (head !== pinnedCommit) {
			if (expectedCommit === undefined) {
				console.warn(PREFIX + "warning: upstream git HEAD " + head + " differs from the upstream.json commit " + recordedCommit);
			} else {
				problems.push("upstream git HEAD " + head + " differs from the expected commit " + expectedCommit);
			}
		}
	}
	if (problems.length > 0) {
		console.error(PREFIX + "found " + problems.length + " problem(s) between " + from + " and the vendored snapshot:");
		for (const problem of problems) console.error("  - " + problem);
		return 1;
	}
	console.log(PREFIX + "assets/ is in sync with " + from + " (" + skills.length + " skills)");
	return 0;
}

/**
 * Entry point.
 *
 * @param argv - arguments after the script name.
 * @returns the process exit code.
 */
export function run(argv, paths = defaultPaths) {
	if (argv.includes("--help")) {
		printUsage();
		return 0;
	}
	const parsed = parseArguments(argv);
	if (parsed.error !== undefined) {
		printUsage();
		console.error(PREFIX + parsed.error);
		return 1;
	}
	const from = resolveFrom(parsed.options.from);
	const sourceRoot = join(from, SKILL_DIRECTORY);
	if (!existsSync(sourceRoot)) {
		console.error(PREFIX + 'no "' + SKILL_DIRECTORY + '/" directory under ' + from + "; pass --from <opengis-skills checkout>");
		return 1;
	}
	const sourceProblems = checkSourceDirectory(sourceRoot);
	if (sourceProblems.length > 0) {
		console.error(PREFIX + "invalid upstream " + SKILL_DIRECTORY + "/ directory under " + from + ":");
		for (const problem of sourceProblems) console.error("  - " + problem);
		return 1;
	}
	const skills = readSkillCatalog(sourceRoot);
	return parsed.options.check
		? runCheck(from, skills, resolveExpectedCommit(parsed.options.expectedCommit), paths)
		: runSync(from, skills, paths);
}

/**
 * Run only when executed as a script. Importing this module (unit tests do)
 * must never touch the working tree: run() in write mode mutates assets/,
 * upstream.json and README.md.
 */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = run(process.argv.slice(2));
	} catch (cause) {
		console.error(PREFIX + (cause instanceof Error ? cause.message : String(cause)));
		process.exitCode = 1;
	}
}
