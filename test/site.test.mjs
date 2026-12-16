import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import config from "../vite.config.js";

const siteRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function read(relativePath) {
  return readFileSync(resolve(siteRoot, relativePath), "utf8");
}

function productRoot() {
  const explicit = process.env.TOKENX_SOURCE_DIR;
  if (
    explicit &&
    existsSync(resolve(explicit, "services/edgeone/src/releases.json"))
  ) {
    return resolve(explicit);
  }

  const output = execFileSync(
    "git",
    ["worktree", "list", "--porcelain"],
    {cwd: siteRoot, encoding: "utf8"},
  );
  let worktree = "";
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      worktree = line.slice("worktree ".length);
    } else if (
      line === "branch refs/heads/main" &&
      existsSync(resolve(worktree, "services/edgeone/src/releases.json"))
    ) {
      return worktree;
    }
  }
  throw new Error("TokenX main worktree was not found.");
}

function semverParts(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  return match ? match.slice(1).map(Number) : null;
}

function compareSemver(leftValue, rightValue) {
  const left = semverParts(leftValue);
  const right = semverParts(rightValue);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function publicReleases(manifest) {
  const pattern = /^TokenX-(\d+\.\d+\.\d+)-(mac|windows)\.(zip|exe)$/;
  const versions = new Map();
  for (const [filename, details] of Object.entries(manifest)) {
    const match = pattern.exec(filename);
    if (!match) continue;
    const [, version, platform] = match;
    const release = versions.get(version) || {};
    release[platform] = {filename, details};
    versions.set(version, release);
  }
  return versions;
}

test("generated website data follows the latest complete public release", () => {
  const sourceRoot = productRoot();
  const productPackage = JSON.parse(
    readFileSync(resolve(sourceRoot, "package.json"), "utf8"),
  );
  const manifest = JSON.parse(
    readFileSync(
      resolve(sourceRoot, "services/edgeone/src/releases.json"),
      "utf8",
    ),
  );
  const generated = JSON.parse(read("public/site-data.json"));
  const releases = publicReleases(manifest);
  const latest = [...releases.keys()]
    .filter((version) => releases.get(version)?.mac && releases.get(version)?.windows)
    .sort(compareSemver)
    .at(-1);
  const published = releases.get(latest);

  assert.equal(generated.version, latest);
  assert.match(generated.releasedAt, /^\d{4}-\d{2}-\d{2}$/);

  const sourceRelease = releases.get(productPackage.version);
  if (!sourceRelease?.mac || !sourceRelease?.windows) {
    assert.notEqual(
      generated.version,
      productPackage.version,
      "an unpublished source version must never become the website latest",
    );
  }
  if (latest === "2.5.0") {
    assert.equal(generated.releasedAt, "2026-11-28");
  }

  for (const platform of ["mac", "windows"]) {
    const expected = published[platform];
    const actual = generated.downloads[platform];
    assert.equal(actual.filename, expected.filename);
    assert.equal(actual.sizeBytes, expected.details.size);
    assert.equal(
      actual.url,
      "https://auth.tokenx.dns.army/downloads/" +
        encodeURIComponent(expected.filename),
    );
  }

  for (const asset of [
    "tokenx.svg",
    "tokenx-wordmark.svg",
    "codex.png",
    "claude.png",
    "grok.png",
    "antigravity.png",
    "workbuddy.png",
  ]) {
    assert.deepEqual(
      readFileSync(resolve(siteRoot, "public/brands", asset)),
      readFileSync(resolve(sourceRoot, "assets", asset)),
      "website brand asset must exactly match the product source: " + asset,
    );
  }
});

test("first paint and offline downloads use the generated release", () => {
  const data = JSON.parse(read("public/site-data.json"));
  assert.deepEqual(JSON.parse(config.define.__TOKENX_RELEASE__), data);
  assert.ok(data.summary?.trim());
  assert.equal(data.updates.length, 3);
  const app = read("src/App.jsx");
  assert.match(app, /const FALLBACK_DATA = __TOKENX_RELEASE__/);
  assert.doesNotMatch(app, /TokenX-\d+\.\d+\.\d+-(?:mac|windows)/);
});

test("homepage contains the product, update, and dual-platform download experience", () => {
  const app = read("src/App.jsx");
  const css = read("src/styles.css");
  const index = read("index.html");
  const pageSource = index + "\n" + app;

  assert.match(index, /<html lang="en">/);
  assert.match(pageSource, /One bridge\./);
  assert.match(app, /id="updates"/);
  assert.match(app, /id="download"/);
  assert.match(app, /Codex/);
  assert.match(app, /Claude/);
  assert.match(app, /Grok/);
  assert.match(app, /Antigravity/);
  assert.match(app, /WorkBuddy/);
  assert.match(app, /macOS Universal/);
  assert.match(app, /Windows x64/);
  assert.match(css, /\.download-link::before/);
  assert.match(css, /\.hero h1 > span\s*\{[\s\S]*?white-space:\s*nowrap/);
  assert.doesNotMatch(app, /download-file|closing-section/);
  assert.doesNotMatch(app, /capability-rail|FeatureSection|id="product"|<span>Local<\/span>/);
  assert.doesNotMatch(pageSource, /3\.0\.0/);
});

test("motion has an accessible fallback and visual assets stay local", () => {
  const app = read("src/App.jsx");
  const logos = read("src/components/LogoMark.jsx");
  const css = read("src/styles.css");
  const index = read("index.html");
  const generated = read("public/site-data.json");

  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(app, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
  assert.match(css, /\.reveal\s*\{[\s\S]*?opacity:\s*0/);
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.reveal\s*\{[\s\S]*?opacity:\s*1/,
  );

  assert.doesNotMatch(css, /@import\s+url/);
  assert.doesNotMatch(css, /url\(\s*["']?https?:\/\//i);
  assert.doesNotMatch(app + logos, /<(?:img|source)\b[^>]*\bsrc=["']https?:\/\//i);
  assert.doesNotMatch(
    index,
    /<(?:link|script|img|source)\b[^>]*(?:href|src)=["']https?:\/\//i,
  );

  for (const asset of [
    "public/brands/tokenx.svg",
    "public/brands/tokenx-wordmark.svg",
    "public/brands/codex.png",
    "public/brands/claude.png",
    "public/brands/grok.png",
    "public/brands/antigravity.png",
    "public/brands/workbuddy.png",
  ]) {
    assert.ok(existsSync(resolve(siteRoot, asset)), "missing brand asset: " + asset);
  }
  assert.match(logos, /brands\/tokenx-wordmark\.svg/);
  assert.match(logos, /brands\/" \+ key \+ "\.png"/);
  assert.doesNotMatch(
    index + app + css + generated,
    /\p{Script=Han}/u,
    "all user-visible website content must remain English",
  );
});
