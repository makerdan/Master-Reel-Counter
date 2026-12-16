import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { runOwnedProcessGroup } from "../lib/owned-process-group.mjs";

const require = createRequire(import.meta.url);
const root = new URL("../../", import.meta.url);
// GHSA-mrhx-c7xc-m3w5: minimum patched Zod is 4.6.6, including all consumers.
test("Zod root and sandbox locks retain the patched collection validator", () => {
  for (const directory of ["", "artifacts/mockup-sandbox/"]) {
    const lock = JSON.parse(readFileSync(new URL(directory + "package-lock.json", root)));
    const versions = Object.entries(lock.packages)
      .filter(([path]) => /(?:^|\/)node_modules\/zod$/.test(path))
      .map(([, value]) => value.version);
    assert.ok(versions.length > 0, directory);
    for (const version of versions) {
      const [major, minor, patch] = version.split(".").map(Number);
      assert.ok(major === 4 && (minor > 6 || minor === 6 && patch >= 6), version);
    }
  }
});

test("installed Zod safely rejects oversized collections in bounded children", () => {
  for (const directory of ["", "artifacts/mockup-sandbox/"]) {
    if (!existsSync(new URL(directory + "node_modules/zod", root))) {
      assert.notEqual(directory, "", "root Zod must be installed");
      continue; // The sandbox lock guard above is unconditional.
    }
    const result = spawnSync(process.execPath, ["--max-old-space-size=128", "--import", "tsx/esm", "-e", `
      const assert = require('node:assert/strict');
      const { z } = require('zod');
      const version = require('zod/package.json').version;
      const [major, minor, patch] = version.split('.').map(Number);
      assert.ok(major === 4 && (minor > 6 || minor === 6 && patch >= 6), version);
      // Check collection size before expanding per-element failures, using
      // public schemas rather than an internal/untyped parse-context option.
      const schema = z.array(z.unknown()).max(8).pipe(z.array(z.object({ value: z.string() })));
      const result = schema.safeParse(Array(250000).fill({ value: false }));
      assert.equal(result.success, false);
      assert.ok(result.error.issues.length <= 32, 'oversized inputs must not expand every element into issues');
      assert.deepEqual(schema.parse([{ value: 'ordinary valid input' }]), [{ value: 'ordinary valid input' }]);
      ${directory === "" ? `
      (async () => {
        const { validateVisionLabels } = await import('./server/providers/poe.ts');
        assert.throws(() => validateVisionLabels(JSON.stringify({ labels: Array(250000).fill({ invalid: true }) }), 1),
          (error) => error.code === 'validation');
        assert.deepEqual(validateVisionLabels('{"labels":["A",null]}', 2), ['A', '']);
        process.stdout.write('zod-resource-guard:ok');
      })().catch((error) => { console.error(error); process.exitCode = 1; });
      ` : "process.stdout.write('zod-resource-guard:ok');"}
    `], { cwd: new URL(directory || "./", root), timeout: 30_000,
      encoding: "utf8", maxBuffer: 64 * 1024 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${directory}: ${result.stderr}`);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /zod-resource-guard:ok/, "child must actually execute its assertions");
  }
});
const from = (consumer, dependency) =>
  createRequire(consumer.resolve(dependency));
const excel = from(require, "exceljs");
const archiver = from(excel, "archiver");
const archiverUtils = from(archiver, "archiver-utils");
const zipStream = from(archiver, "zip-stream");
const zipArchiverUtils = from(zipStream, "archiver-utils");
const readdir = from(archiver, "readdir-glob");
const minimatch = from(readdir, "minimatch");
const postcss = from(require, "postcss");
const tailwind = from(from(require, "@tailwindcss/vite"), "@tailwindcss/node");
const vite = from(require, "vite");
const tinyglobby = from(vite, "tinyglobby");
const hpmMicromatch = from(from(require, "http-proxy-middleware"), "micromatch");
const tailwindMicromatch = from(from(require, "tailwindcss"), "micromatch");
const picomatchConsumers = [hpmMicromatch, tailwindMicromatch, vite, tinyglobby];
const selectorConsumers = ["tailwindcss", "@tailwindcss/typography", "postcss-nested"]
  .map(name => from(require, name));
const consumers = [
  ["fast-xml-parser", "5.12.0", from(require, "@google-cloud/storage")],
  ["glob", "14.0.6", from(from(require, "gaxios"), "rimraf")],
  ["glob", "14.0.6", archiverUtils],
  ["glob", "14.0.6", zipArchiverUtils],
  ["unzipper", "0.12.5", excel],
  ["ws", "8.23.0", require],
  ["ws", "8.23.0", from(require, "openai")],
  ["http-proxy-middleware", "3.0.11", require],
  ["minimatch", "11.0.8", readdir],
  ["vite", "7.3.8", require],
  ["vite", "7.3.8", from(require, "@vitejs/plugin-react")],
  ["vite", "7.3.8", from(require, "@tailwindcss/vite")],
  ["brace-expansion", "5.0.12", minimatch],
  ["source-map-js", "1.2.2", postcss],
  ["source-map-js", "1.2.2", tailwind],
  ["fast-xml-parser", "5.12.0", from(require, "@google-cloud/storage")],
  ...selectorConsumers.map(consumer => ["postcss-selector-parser", "7.1.7", consumer]),
];
const sandbox = createRequire(new URL("artifacts/mockup-sandbox/package.json", root));
// Root-only CI installs do not install the independent artifact. Its lockfile
// must always be checked; installed-consumer/build checks run when it is present.
const sandboxInstalled = existsSync(new URL("artifacts/mockup-sandbox/node_modules", root));
const sandboxOptions = {
  skip: sandboxInstalled ? false : "sandbox not installed; both lockfile guards still run",
};
const floors = new Map([
  ["fast-xml-parser", "5.12.0"],
  ["zod", "4.6.6"],
  ["vite", "7.3.8"],
  ["postcss", "8.5.28"],
  ["source-map-js", "1.2.2"],
  ["brace-expansion", "5.0.12"],
  ["browserslist", "4.28.9"],
  ["follow-redirects", "1.16.2"],
  ["minimatch", "11.0.8"],
  ["lodash", "4.18.0"],
  ["sharp", "0.35.5"],
  ["multer", "2.5.0"],
  ["ip-address", "10.7.1"],
  ["postcss-selector-parser", "7.1.6"],
  ["baseline-browser-mapping", "2.11.0"],
  ["@babel/core", "7.29.6"],
]);
test("Zod consumers use patched compatible adapters and bound oversized collections", () => {
  const contexts = [require, ...["drizzle-zod", "openai", "zod-validation-error", "@hookform/resolvers"]
    .map(name => from(require, name))];
  if (sandboxInstalled) contexts.push(sandbox, from(sandbox, "@hookform/resolvers"));
  for (const consumer of contexts) {
    patched(metadata(consumer.resolve("zod"), "zod").version, "4.6.6");
  }
  patched(metadata(require.resolve("drizzle-zod"), "drizzle-zod").version, "0.8.3");
  patched(metadata(require.resolve("@hookform/resolvers"), "@hookform/resolvers").version, "5.2.2");
  patched(metadata(require.resolve("zod-validation-error"), "zod-validation-error").version, "5.0.0");
  assert.throws(() => patched("3.25.76", "4.6.6"));
  assert.throws(() => patched("4.6.5", "4.6.6"));
  for (const consumer of [require, ...(sandboxInstalled ? [sandbox] : [])]) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--max-old-space-size=64", "--input-type=commonjs", "-e", `
      const assert = require("node:assert/strict");
      const { z } = require(${JSON.stringify(consumer.resolve("zod"))});
      const schema = z.array(z.string()).max(10);
      assert.deepEqual(schema.parse(["one", "two"]), ["one", "two"]);
      const result = schema.safeParse(Array(1000000).fill(123));
      assert.equal(result.success, false);
      assert.equal(result.error.issues.length, 1);
      assert.equal(result.error.issues[0].code, "too_big");
      console.log("bounded collection passed");
    `], { env, encoding: "utf8", timeout: 10000, killSignal: "SIGKILL", maxBuffer: 16384 });
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "bounded collection passed");
  }
});
const releaseLines = new Map([
  ["picomatch", { 2: "2.3.2", 3: "3.0.2", 4: "4.0.4" }],
  ["nanoid", { 3: "3.3.18", 5: "5.1.16" }],
  ["semver", { 6: "6.3.2", 7: "7.8.6" }],
]);

test("portable locked installs retain fixed Zod and compatible adapters", { timeout: 190000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "zod-locked-install-"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    for (const base of ["", "artifacts/mockup-sandbox/"]) {
      const installDir = join(directory, base ? "sandbox" : "root");
      mkdirSync(installDir, { recursive: true });
      for (const file of ["package.json", "package-lock.json"]) {
        copyFileSync(new URL(`${base}${file}`, root), join(installDir, file));
      }
      let output = "";
      const result = await runOwnedProcessGroup("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
        cwd: installDir, env, signal: controller.signal,
        terminationGraceMs: 250, terminationWaitMs: 1500,
        onOutput(chunk) { output = (output + chunk.toString()).slice(-16384); },
      });
      assert.equal(result.status, 0, output);
      assert.equal(result.groupGone, true);
      const installed = createRequire(join(installDir, "package.json"));
      for (const name of base ? ["@hookform/resolvers"] : ["drizzle-zod", "openai", "zod-validation-error", "@hookform/resolvers"]) {
        patched(metadata(from(installed, name).resolve("zod"), "zod").version, "4.6.6");
      }
      patched(metadata(installed.resolve("zod"), "zod").version, "4.6.6");
      if (!base) {
        const storage = from(installed, "@google-cloud/storage");
        patched(metadata(storage.resolve("fast-xml-parser"), "fast-xml-parser").version, "5.12.0");
        const rimraf = from(from(installed, "gaxios"), "rimraf");
        patched(metadata(rimraf.resolve("glob"), "glob").version, "14.0.6");
        const installedReaddir = from(from(from(installed, "exceljs"), "archiver"), "readdir-glob");
        patched(metadata(installedReaddir.resolve("minimatch"), "minimatch").version, "11.0.8");
        const installedArchiver = from(installed, "exceljs").resolve("archiver");
        const installedArchiverRequire = createRequire(installedArchiver);
        for (const consumer of [
          from(installedArchiverRequire, "archiver-utils"),
          from(from(installedArchiverRequire, "zip-stream"), "archiver-utils"),
        ]) {
          patched(metadata(consumer.resolve("glob"), "glob").version, "14.0.6");
        }
        patched(metadata(from(installed, "exceljs").resolve("unzipper"), "unzipper").version, "0.12.5");
        patched(metadata(installed.resolve("http-proxy-middleware"), "http-proxy-middleware").version, "3.0.11");
        patched(metadata(installed.resolve("ws"), "ws").version, "8.23.0");
        patched(metadata(from(installed, "openai").resolve("ws"), "ws").version, "8.23.0");
        const proxy = from(from(installed, "http-proxy-middleware"), "http-proxy");
        patched(metadata(proxy.resolve("follow-redirects"), "follow-redirects").version, "1.16.2");
        patched(metadata(from(installed, "@google-cloud/storage").resolve("fast-xml-parser"),
          "fast-xml-parser").version, "5.12.0");
        patched(metadata(from(installed, "sharp").resolve("semver"), "semver").version, "7.8.6");
        const installedNodeAbi = from(from(from(installed, "better-sqlite3"), "prebuild-install"), "node-abi");
        patched(metadata(installedNodeAbi.resolve("semver"), "semver").version, "7.8.6");
        const installedBabel = from(from(installed, "@vitejs/plugin-react"), "@babel/core");
        patched(metadata(installedBabel.resolve("semver"), "semver").version, "6.3.2");
      } else {
        const installedSandboxBabel = from(installed, "@babel/core");
        patched(metadata(installedSandboxBabel.resolve("semver"), "semver").version, "6.3.2");
      }
    }
  } finally {
    clearTimeout(timer);
    rmSync(directory, { recursive: true, force: true });
  }
});

function assignedPatched(name, version) {
  if (name === "glob") {
    return patched(version, "14.0.6");
  }
  if (name === "esbuild") {
    assert.match(version, /^0\.\d+\.\d+$/, "require a stable esbuild release");
    const [, minor, patch] = version.split(".").map(Number);
    // GHSA-g7r4-m6w7-qqqr affects [0.27.3, 0.28.1), not older
    // esbuild lines still used by the root app and its TypeScript loader.
    assert.ok(minor < 27 || (minor === 27 && patch < 3) ||
      (minor === 28 && patch >= 1) || minor > 28,
    `esbuild ${version} is affected by GHSA-g7r4-m6w7-qqqr`);
    return;
  }
  const minimum = releaseLines.has(name)
    ? releaseLines.get(name)[version.split(".")[0]]
    : floors.get(name);
  assert.ok(minimum, `unsupported ${name} release line: ${version}`);
  patched(version, minimum);
}

function patched(version, minimum) {
  assert.match(version, /^\d+\.\d+\.\d+$/, "require a stable release");
  const actual = version.split(".").map(Number);
  const floor = minimum.split(".").map(Number);
  assert.equal(actual[0], floor[0], "preserve the compatible major");
  assert.ok(actual[1] > floor[1] ||
    (actual[1] === floor[1] && actual[2] >= floor[2]),
  `require ${minimum} or later compatible patch, found ${version}`);
}

function metadata(entry, name) {
  let directory = dirname(entry);
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      if (pkg.name === name) return pkg;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = dirname(directory);
    assert.notEqual(parent, directory, `missing metadata for ${name}`);
    directory = parent;
  }
}

function boundedFixture(source) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--max-old-space-size=128", "-e", source], {
    cwd: root, env, encoding: "utf8", timeout: 10_000,
    killSignal: "SIGKILL", maxBuffer: 64 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "fixture passed", "prove fixture executed");
}

test("storage XML parser bounds unterminated stop-node tags and preserves valid XML", () => {
  boundedFixture(`
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');
    const storage = createRequire(require.resolve('@google-cloud/storage'));
    const { XMLParser } = storage('fast-xml-parser');
    const parser = new XMLParser({ stopNodes: ['stop'] });
    assert.deepEqual(parser.parse('<stop><a>ordinary</a></stop>'),
      { stop: '<a>ordinary</a>' });
    assert.deepEqual(new XMLParser().parse(
      '<ListBucketResult><Contents><Key>photos/example.png</Key><Size>123</Size></Contents></ListBucketResult>'
    ), { ListBucketResult: { Contents: { Key: 'photos/example.png', Size: 123 } } });
    // GHSA-474x-hrwr-fgx4: repeated failed lookahead used to rescan
    // the remaining input quadratically. The child has a hard deadline.
    assert.throws(() => parser.parse('<stop>' + '<a '.repeat(1_000_000)));
    process.stdout.write('fixture passed');
  `);
});

test("tooling consumers and every installed lockfile copy exclude affected versions", () => {
  for (const [name, minimum, consumer] of consumers) {
    patched(metadata(consumer.resolve(name), name).version, minimum);
  }
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));
  for (const [name, minimum] of new Map(consumers.map(([name, minimum]) => [name, minimum]))) {
    const copies = Object.entries(lock.packages).filter(([path]) =>
      path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`));
    assert.ok(copies.length, `missing ${name} from lock`);
    for (const [path, pkg] of copies) {
      const check = version => name === "glob" ? assignedPatched(name, version) : patched(version, minimum);
      check(pkg.version);
      check(JSON.parse(readFileSync(new URL(`${path}/package.json`, root), "utf8")).version);
    }
  }

  for (const consumer of picomatchConsumers) {
    assignedPatched("picomatch", metadata(consumer.resolve("picomatch"), "picomatch").version);
  }

  const rootBabel = from(from(require, "@vitejs/plugin-react"), "@babel/core");
  const rootNodeAbi = from(from(from(require, "better-sqlite3"), "prebuild-install"), "node-abi");
  for (const [minimum, consumer] of [
    ["7.8.6", from(require, "sharp")],
    ["7.8.6", rootNodeAbi],
    ["6.3.2", rootBabel],
    ["6.3.2", from(rootBabel, "@babel/helper-compilation-targets")],
  ]) {
    patched(metadata(consumer.resolve("semver"), "semver").version, minimum);
  }
});

test("semver consumers preserve range checks and bound crafted v/= range strings", { timeout: 15_000 }, () => {
  const rootBabel = from(from(require, "@vitejs/plugin-react"), "@babel/core");
  const rootNodeAbi = from(from(from(require, "better-sqlite3"), "prebuild-install"), "node-abi");
  const semverConsumers = [
    ["sharp", from(require, "sharp")],
    ["node-abi", rootNodeAbi],
    ["root @babel/core", rootBabel],
    ...(sandboxInstalled ? [["sandbox @babel/core", from(from(sandbox, "@vitejs/plugin-react"), "@babel/core")]] : []),
  ];
  for (const [label, consumer] of semverConsumers) {
    boundedFixture(`
      const assert = require("node:assert/strict");
      const semver = require(${JSON.stringify(consumer.resolve("semver"))});
      assert.equal(semver.satisfies("7.8.6", ">=7.0.0 <8.0.0"), true, ${JSON.stringify(label)});
      assert.equal(semver.satisfies("7.8.5", ">=7.8.6"), false, ${JSON.stringify(label)});
      assert.ok(semver.validRange("^7.8.6"), ${JSON.stringify(label)});
      // GHSA-rfgr-cjwv-66j6: long runs of '=' or 'v' in range parsing caused quadratic CPU use.
      for (const crafted of ["=".repeat(64_000) + "1.0.0", "v".repeat(64_000) + "1.0.0"]) {
        assert.equal(semver.validRange(crafted), null);
      }
      console.log("fixture passed");
    `);
  }
});

test("version guards reject the previously installed vulnerable versions", () => {
  for (const [old, minimum] of [
    ["7.3.1", "7.3.8"], ["7.3.6", "7.3.8"], ["7.3.7", "7.3.8"], ["5.0.9", "5.0.12"],
    ["1.2.1", "1.2.2"], ["8.5.8", "8.5.28"], ["4.28.1", "4.28.9"],
    ["1.16.0", "1.16.2"], ["1.16.1", "1.16.2"],
    ["5.7.3", "5.12.0"], ["5.11.2", "5.12.0"],
  ]) {
    assert.throws(() => patched(old, minimum), /require .*found/);
    assert.doesNotThrow(() => patched(minimum, minimum));
  }
});

test("assigned advisory guards reject every original active package/version finding", () => {
  for (const [name, versions] of [
    ["fast-xml-parser", ["5.7.3", "5.11.2"]],
    ["picomatch", ["2.3.1", "4.0.3"]],
    ["browserslist", ["4.28.1"]],
    ["vite", ["7.3.1", "7.3.6", "7.3.7"]],
    ["follow-redirects", ["1.16.0", "1.16.1"]],
    ["glob", ["7.2.3", "9.0.0", "10.5.0", "13.0.6", "14.0.1", "14.0.4", "14.0.5"]],
    ["minimatch", ["10.2.5", "10.2.6", "11.0.0"]],
    ["unzipper", ["0.10.14", "0.12.4"]],
    ["ws", ["8.21.1", "8.22.2"]],
    ["http-proxy-middleware", ["3.0.7", "3.0.10"]],
    ["brace-expansion", ["5.0.9"]],
    ["postcss", ["8.5.8"]],
    ["lodash", ["4.17.23"]],
    ["sharp", ["0.35.4"]],
    ["nanoid", ["3.3.11"]],
    ["multer", ["2.3.0", "2.4.0"]],
    ["ip-address", ["10.7.0"]],
    ["postcss-selector-parser", ["6.0.10", "6.1.4"]],
    ["baseline-browser-mapping", ["2.10.9"]],
    ["@babel/core", ["7.29.0"]],
    ["esbuild", ["0.27.4", "0.28.0"]],
    ["semver", ["6.3.1", "7.8.5"]],
  ]) {
    for (const version of versions) {
      assert.throws(() => assignedPatched(name, version), undefined, `${name}@${version}`);
    }
  }
  for (const [name, versions] of [
    ...[...floors].map(([name, minimum]) => [name, [minimum]]),
    ["picomatch", ["2.3.2", "3.0.2", "4.0.4"]],
    ["nanoid", ["3.3.18", "5.1.16"]],
    ["semver", ["6.3.2", "7.8.6"]],
    ["glob", ["14.0.6", "14.0.9"]],
    ["esbuild", ["0.25.12", "0.27.2", "0.28.1", "0.28.2"]],
  ]) {
    for (const version of versions) assert.doesNotThrow(() => assignedPatched(name, version));
  }
});

for (const base of ["", "artifacts/mockup-sandbox/"]) {
  test(`${base || "root/"} patched lockfile keeps tarballs portable for clean CI installs`, () => {
    const lock = JSON.parse(readFileSync(new URL(`${base}package-lock.json`, root), "utf8"));
    for (const [path, pkg] of Object.entries(lock.packages)) {
      if (!pkg.resolved) continue;
      const url = new URL(pkg.resolved);
      assert.equal(url.protocol, "https:", path);
      assert.equal(url.hostname, "registry.npmjs.org", path);
    }
  });

  test(`${base || "root/"} lockfile and installed copies exclude all active assigned vulnerabilities`, () => {
    const lock = JSON.parse(readFileSync(new URL(`${base}package-lock.json`, root), "utf8"));
    const seen = new Set();
    for (const [path, pkg] of Object.entries(lock.packages)) {
      const name = path.split("node_modules/").at(-1);
      if (!floors.has(name) && !releaseLines.has(name) && name !== "esbuild" && name !== "glob") continue;
      seen.add(name);
      assignedPatched(name, pkg.version);
      if (!base || sandboxInstalled) {
        const installed = JSON.parse(readFileSync(new URL(`${base}${path}/package.json`, root), "utf8"));
        assert.equal(installed.version, pkg.version, `installed/locked mismatch: ${base}${path}`);
      }
    }
    for (const name of base
      ? ["vite", "postcss", "source-map-js", "browserslist", "picomatch", "nanoid",
        "semver", "lodash", "baseline-browser-mapping", "@babel/core", "esbuild"]
      : [...floors.keys(), ...releaseLines.keys(), "esbuild"]) {
      assert.ok(seen.has(name), `missing ${name} from ${base || "root/"} lockfile`);
    }
  });
}

test("sandbox Vite, CSS and Babel consumers resolve patched dependencies", sandboxOptions, () => {
  const css = from(from(sandbox, "vite"), "postcss");
  const node = from(from(sandbox, "@tailwindcss/vite"), "@tailwindcss/node");
  const babel = from(from(sandbox, "@vitejs/plugin-react"), "@babel/core");
  for (const [name, consumer] of [
    ["vite", sandbox],
    ["vite", from(sandbox, "@vitejs/plugin-react")],
    ["vite", from(sandbox, "@tailwindcss/vite")],
    ["postcss", from(sandbox, "vite")],
    ["source-map-js", css],
    ["source-map-js", node],
    ["browserslist", from(babel, "@babel/helper-compilation-targets")],
    ["@babel/core", from(sandbox, "@vitejs/plugin-react")],
    ["semver", babel],
    ["semver", from(babel, "@babel/helper-compilation-targets")],
    ["picomatch", from(sandbox, "micromatch")],
    ["picomatch", from(sandbox, "vite")],
    ["picomatch", from(from(sandbox, "vite"), "tinyglobby")],
    ["lodash", from(sandbox, "recharts")],
    ["esbuild", from(sandbox, "vite")],
  ]) {
    assignedPatched(name, metadata(consumer.resolve(name), name).version);
  }
});

test("all selector-parser consumers preserve selectors and bound flat-selector parsing", { timeout: 15_000 }, () => {
  for (const consumer of selectorConsumers) {
    boundedFixture(`
      const assert = require("node:assert/strict");
      const parser = require(${JSON.stringify(consumer.resolve("postcss-selector-parser"))});
      const selector = 'article > .reel:is(.active, #selected)[data-label="A B"]::before';
      assert.equal(parser().processSync(selector), selector);
      const long = ".a".repeat(100000);
      const result = parser().astSync(long);
      assert.equal(result.first.nodes.length, 100000);
      assert.equal(result.toString(), long);
      console.log("fixture passed");
    `);
  }
});

for (const [label, consumer] of [
  ["root glob", from(require, "micromatch")],
  ["root Vite", from(require, "vite")],
  ...(sandboxInstalled ? [
    ["sandbox glob", from(sandbox, "micromatch")],
    ["sandbox Vite", from(sandbox, "vite")],
    ["sandbox tinyglobby", from(from(sandbox, "vite"), "tinyglobby")],
  ] : []),
]) {
  test(`${label} picomatch preserves matching and rejects inherited POSIX classes`, { timeout: 15_000 }, () => {
    boundedFixture(`
      const assert = require("node:assert/strict");
      const picomatch = require(${JSON.stringify(consumer.resolve("picomatch"))});
      assert.equal(picomatch("**/*.tsx")("src/App.tsx"), true);
      assert.equal(picomatch("**/*.tsx")("src/App.css"), false);
      assert.equal(picomatch("[[:digit:]].txt")("7.txt"), true);
      for (const name of ["constructor", "toString", "__proto__"]) {
        assert.equal(picomatch("[[:" + name + ":]]")("c"), false);
      }
      for (const pattern of ["+(a|aa)", "+(+(a))", "*(+(a))"]) {
        assert.equal(picomatch(pattern)("a".repeat(40) + "!"), false);
      }
      console.log("fixture passed");
    `);
  });
}

test("modern glob stops filesystem traversal after cancellation", { timeout: 15_000 }, () => {
  const modern = from(from(require, "gaxios"), "rimraf");
  boundedFixture(`
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    const { glob } = require(${JSON.stringify(modern.resolve("glob"))});
    const directory = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "glob-abort-"));
    (async () => {
      try {
        for (let i = 0; i < 8; i++)
          fs.mkdirSync(path.join(directory, "branch-" + i, "nested"), { recursive: true });
        const normal = await glob("**/nested", { cwd: directory });
        assert.equal(normal.length, 8, "positive control must traverse the fixture");
        const controller = new AbortController();
        const reason = new Error("fixture abort");
        let reads = 0;
        const instrumented = {
          ...fs,
          readdir(...args) {
            reads++;
            const cb = args.pop();
            fs.readdir(...args, (error, entries) => {
              if (!controller.signal.aborted) controller.abort(reason);
              cb(error, entries);
            });
          },
        };
        await assert.rejects(glob("**/*", {
          cwd: directory, fs: instrumented, signal: controller.signal,
        }), error => error === reason);
        const atRejection = reads;
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(atRejection, 1, "abort on first completed read");
        assert.equal(reads, atRejection, "no recursive reads after rejection");
        console.log("fixture passed");
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `);
});

test("minimatch bounds globparts amplification at optimization level two", { timeout: 15_000 }, () => {
  boundedFixture(`
    const assert = require("node:assert/strict");
    const { Minimatch, minimatch } = require(${JSON.stringify(readdir.resolve("minimatch"))});
    assert.equal(minimatch("reports/reel.xlsx", "**/*.xlsx", { optimizationLevel: 2 }), true);
    assert.equal(minimatch("reports/reel.txt", "**/*.xlsx", { optimizationLevel: 2 }), false);
    const pattern = "a/" + "**/../".repeat(32) + "target";
    const compiled = new Minimatch(pattern, { optimizationLevel: 2 });
    assert.ok(compiled.globParts.length <= 64, "preprocessing must not amplify globparts exponentially");
    console.log("fixture passed");
  `);
});

test("export-resolved brace parser bounds deep nesting, long chains and rewrite work", { timeout: 15_000 }, () => {
  boundedFixture(`
    const assert = require("node:assert/strict");
    const { expand } = require(${JSON.stringify(minimatch.resolve("brace-expansion"))});
    const { minimatch } = require(${JSON.stringify(readdir.resolve("minimatch"))});
    assert.deepEqual(expand("file-{a,b}.xlsx"), ["file-a.xlsx", "file-b.xlsx"]);
    assert.equal(minimatch("file-b.xlsx", "file-{a,b}.xlsx"), true);
    for (const pattern of [
      "{".repeat(4000) + "a,b" + "}".repeat(4000),
      "{a,b}".repeat(1500),
      "{a},b" + "}".repeat(20000),
    ]) {
      try {
        const expanded = expand(pattern);
        assert.ok(expanded.length <= 100000);
        assert.ok(expanded.reduce((sum, item) => sum + item.length, 0) <= 4000000);
      } catch (error) {
        assert.ok(error instanceof RangeError, String(error));
        assert.doesNotMatch(error.message, /call stack|heap/i);
        assert.match(error.message, /max|limit|exceed|expansion/i);
      }
    }
    console.log("fixture passed");
  `);
});

for (const [label, consumer] of [["PostCSS", postcss], ["Tailwind node", tailwind]]) {
  test(`${label} source maps reject invalid and amplified indexed offsets`, { timeout: 15_000 }, () => {
    boundedFixture(`
      const assert = require("node:assert/strict");
      const { SourceMapConsumer, SourceMapGenerator } = require(${JSON.stringify(consumer.resolve("source-map-js"))});
      const flat = { version: 3, sources: ["input.css"], names: [], mappings: "AAAA", sourcesContent: ["a{}"] };
      const indexed = (line, column, map = flat) => ({
        version: 3, sections: [{ offset: { line, column }, map }]
      });
      for (const value of [-1, 0.5, NaN, Infinity, "1", Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => new SourceMapConsumer(indexed(value, 0)), /offset/i);
        assert.throws(() => new SourceMapConsumer(indexed(0, value)), /offset/i);
      }
      assert.throws(() => new SourceMapConsumer(indexed(10000001, 0)), /offset/i);
      assert.throws(() => new SourceMapConsumer(indexed(6000000, 0, indexed(6000000, 0))), /offset/i);
      const valid = new SourceMapConsumer(indexed(2, 0));
      const mappings = [];
      valid.eachMapping(mapping => mappings.push(mapping));
      assert.equal(mappings.length, 1);
      assert.equal(mappings[0].source, "input.css");
      assert.equal(mappings[0].generatedLine, 3);
      assert.equal(mappings[0].generatedColumn, 0);
      // Indexed consumers expose mappings, but do not initialize the basic
      // consumer's sourceRoot metadata expected by fromSourceMap.
      const generator = new SourceMapGenerator();
      valid.eachMapping(mapping => generator.addMapping({
        generated: { line: mapping.generatedLine, column: mapping.generatedColumn },
        original: { line: mapping.originalLine, column: mapping.originalColumn },
        source: mapping.source,
      }));
      const generated = generator.toJSON();
      assert.equal(generated.mappings, ";;AAAA");
      assert.deepEqual(generated.sources, ["input.css"]);
      assert.equal(SourceMapGenerator.fromSourceMap(new SourceMapConsumer(flat)).toJSON().mappings, "AAAA");
      console.log("fixture passed");
    `);
  });
}

test("ExcelJS consumer preserves workbook values and styles on serialization", { timeout: 15_000 }, () => {
  boundedFixture(`
    const assert = require("node:assert/strict");
    const ExcelJS = require(${JSON.stringify(require.resolve("exceljs"))});
    (async () => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("Reel Count");
      sheet.columns = [{ width: 22 }, { width: 14 }];
      sheet.addRow(["Catalog:", "Footage (ft):"]);
      sheet.getCell("A1").font = { bold: true, color: { argb: "FFEA580C" } };
      sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF5F0EB" } };
      sheet.addRow(["TEST-14", 500]);
      const restored = new ExcelJS.Workbook();
      await restored.xlsx.load(await workbook.xlsx.writeBuffer());
      const output = restored.getWorksheet("Reel Count");
      assert.equal(output.getCell("A2").value, "TEST-14");
      assert.equal(output.getCell("B2").value, 500);
      assert.equal(output.getCell("A1").font.bold, true);
      assert.equal(output.getCell("A1").fill.fgColor.argb, "FFF5F0EB");
      assert.equal(output.getColumn(1).width, 22);
      console.log("fixture passed");
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `);
});

test("Tailwind 3 retains theme, dark mode, typography, and animation output", { timeout: 20_000 }, () => {
  const source = `
    const assert = require("node:assert/strict");
    const postcss = require("postcss");
    const tailwind = require("tailwindcss");
    const config = require("./tailwind.config.ts").default;
    const fixture = {
      ...config,
      content: [{ raw: '<article class="bg-background dark:bg-stone-900 prose dark:prose-invert animate-in fade-in-0 animate-accordion-down"></article>' }],
    };
    postcss([tailwind(fixture)])
      .process("@tailwind base; @tailwind components; @tailwind utilities;", { from: undefined })
      .then(({ css }) => {
        for (const output of [
          ".bg-background", "dark\\\\:bg-stone-900", "--tw-prose-body",
          "animate-in", "animate-accordion-down", "@keyframes accordion-down",
        ]) assert.ok(css.includes(output), "missing generated CSS: " + output);
        console.log("fixture passed");
      })
      .catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    "--max-old-space-size=128", "--require", "tsx/cjs", "-e", source,
  ], {
    cwd: root, env, encoding: "utf8", timeout: 15_000,
    killSignal: "SIGKILL", maxBuffer: 64 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "fixture passed", "prove CSS fixture executed");
});

test("patched Vite produces the application's production client and server", { timeout: 125_000 }, async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  let output = "";
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    const result = await runOwnedProcessGroup("npm", ["run", "build"], {
      cwd: root, env, signal: controller.signal,
      terminationGraceMs: 250, terminationWaitMs: 1500,
      onOutput(chunk) { output = (output + chunk.toString()).slice(-64 * 1024); },
    });
    assert.equal(controller.signal.aborted, false, "production build deadline");
    assert.equal(result.status, 0, output);
    assert.equal(result.groupGone, true, "build must not leave processes behind");
    assert.match(readFileSync(new URL("dist/public/index.html", root), "utf8"), /\/assets\//);
    assert.ok(readFileSync(new URL("dist/index.cjs", root)).length > 0);
    const css = readdirSync(new URL("dist/public/assets/", root))
      .filter(name => name.endsWith(".css"))
      .map(name => readFileSync(new URL(`dist/public/assets/${name}`, root), "utf8"))
      .join("\n");
    assert.ok(css.length > 0, "production CSS output must exist");
    for (const output of [".bg-background", ".dark", "--background:", ".animate-spin"]) {
      assert.ok(css.includes(output), `missing production CSS output: ${output}`);
    }
  } finally {
    clearTimeout(timer);
  }
});

test("patched sandbox tooling typechecks and builds its preview", { ...sandboxOptions, timeout: 65_000 }, async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  const env = { ...process.env, PORT: "5000", BASE_PATH: "/__mockup/" };
  delete env.NODE_TEST_CONTEXT;
  try {
    for (const script of ["typecheck", "build"]) {
      let output = "";
      const result = await runOwnedProcessGroup("npm", ["run", script], {
        cwd: new URL("artifacts/mockup-sandbox/", root), env, signal: controller.signal,
        terminationGraceMs: 250, terminationWaitMs: 1500,
        onOutput(chunk) { output = (output + chunk.toString()).slice(-64 * 1024); },
      });
      assert.equal(controller.signal.aborted, false, `sandbox ${script} deadline`);
      assert.equal(result.status, 0, output);
      assert.equal(result.groupGone, true, "sandbox tooling must not leave processes behind");
    }
    assert.match(readFileSync(new URL("artifacts/mockup-sandbox/dist/index.html", root), "utf8"), /\/assets\//);
  } finally {
    clearTimeout(timer);
  }
});
