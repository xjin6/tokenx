import {execFileSync} from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const siteRoot = resolve(scriptDir, "..");
const requiredFiles = [
  "package.json",
  "FEATURE_UPDATES.md",
  "services/edgeone/src/releases.json",
  "assets/tokenx.svg",
  "assets/tokenx-wordmark.svg",
  "assets/codex.png",
  "assets/claude.png",
  "assets/grok.png",
  "assets/antigravity.png",
  "assets/workbuddy.png"
];

function isProductRoot(path) {
  return requiredFiles.every((name) => existsSync(resolve(path, name)));
}

function mainWorktree() {
  try {
    const output = execFileSync(
      "git",
      ["worktree", "list", "--porcelain"],
      {cwd: siteRoot, encoding: "utf8"}
    );
    let path = "";
    for (const line of output.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        path = line.slice("worktree ".length);
      } else if (line === "branch refs/heads/main" && isProductRoot(path)) {
        return path;
      }
    }
  } catch {
    // The explicit environment variable and adjacent CI checkout remain usable.
  }
  return "";
}

function sourceRoot() {
  const flagIndex = process.argv.indexOf("--source");
  const flagValue = flagIndex >= 0 ? process.argv[flagIndex + 1] : "";
  const candidates = [
    flagValue,
    process.env.TOKENX_SOURCE_DIR,
    resolve(siteRoot, "../product")
  ].filter(Boolean);
  const found = candidates.find(isProductRoot) || mainWorktree();
  if (!found) {
    throw new Error(
      "TokenX main checkout not found. Set TOKENX_SOURCE_DIR or pass --source <path>."
    );
  }
  return resolve(found);
}

function semver(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  return match ? match.slice(1).map(Number) : null;
}

function compareSemver(a, b) {
  const left = semver(a);
  const right = semver(b);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

const englishReleaseCopy = {
  "3.2.6": {
    releasedAt: "2026-12-17",
    summary: "This update reduces Windows 10 redraws, improves session renewal and gives stalled Codex uploads a fresh connection.",
    updates: [
      {
        title: "Steadier Windows 10 panel",
        description:
          "Status dots stay still to reduce flicker. Switches and hover effects respond immediately, and usage labels stay visible as they update."
      },
      {
        title: "More reliable session renewal",
        description:
          "TokenX checks in earlier on timed plans. Canceling one request no longer delays verification for the next one."
      },
      {
        title: "A fresh connection for retries",
        description:
          "If the server times out while reading a Codex upload, TokenX retries once over a new connection. Your saved chat stays intact."
      }
    ]
  },
  "3.2.5": {
    releasedAt: "2026-12-17",
    summary: "TokenX now refreshes the Windows panel more smoothly, retries stalled Codex uploads and lets each service recover independently.",
    updates: [
      {
        title: "Smoother Windows refreshes",
        description:
          "Usage and status changes redraw only the areas that changed. TokenX retries device verification when secure storage is temporarily busy."
      },
      {
        title: "A second chance for large uploads",
        description:
          "If a Codex upload times out while the server reads it, TokenX can compress the request and retry once. Your original chat stays intact."
      },
      {
        title: "Independent service recovery",
        description:
          "Start or retry Codex, Claude, Grok, Antigravity or WorkBuddy while the others keep running. Both WorkBuddy editions can now update independently."
      }
    ]
  },
  "3.1.1": {
    releasedAt: "2026-12-09",
    summary: "WorkBuddy joins the desktop panel alongside Codex, Claude, Grok and Antigravity. Long Codex conversations can recover from oversized image uploads.",
    updates: [
      {
        title: "WorkBuddy joins TokenX",
        description:
          "A fifth independent service with its own local gateway and permission, without touching personal sign-in, conversations, MCP, Remote Host, or workspaces."
      },
      {
        title: "Five native services",
        description:
          "Launch and control Codex, Claude, Grok, Antigravity, and WorkBuddy from the same native Mac or Windows panel."
      },
      {
        title: "Long image chats recover",
        description:
          "Codex can compact oversized temporary image payloads while preserving text, tool relationships, reasoning, and the original local chat."
      }
    ]
  },
  "2.5.0": {
    releasedAt: "2026-11-28",
    summary: "Use Codex Fast, generate and edit images, and track shared AI Credit usage across your services.",
    updates: [
      {
        title: "Codex Fast",
        description:
          "Verified Fast endpoints appear in Codex’s native Fast control, with usage attributed to the model actually called."
      },
      {
        title: "Image generation and editing",
        description:
          "When supported by your account, generate images in Codex and continue editing with reference images."
      },
      {
        title: "Stronger permissions and metering",
        description:
          "Source isolation, permission changes, and shared AI Credit metering stay aligned; stale requests are invalidated safely."
      }
    ]
  }
};

const productRoot = sourceRoot();
const productPackage = JSON.parse(
  readFileSync(resolve(productRoot, "package.json"), "utf8")
);
if (productPackage.name !== "tokenx") {
  throw new Error("The selected source checkout is not the TokenX product repository.");
}

const brandAssets = [
  "tokenx.svg",
  "tokenx-wordmark.svg",
  "codex.png",
  "claude.png",
  "grok.png",
  "antigravity.png",
  "workbuddy.png"
];
const brandOutput = resolve(siteRoot, "public/brands");
mkdirSync(brandOutput, {recursive: true});
for (const filename of brandAssets) {
  copyFileSync(
    resolve(productRoot, "assets", filename),
    resolve(brandOutput, filename)
  );
}
copyFileSync(
  resolve(productRoot, "assets/tokenx.svg"),
  resolve(siteRoot, "public/tokenx.svg")
);

const releases = JSON.parse(
  readFileSync(
    resolve(productRoot, "services/edgeone/src/releases.json"),
    "utf8"
  )
);
const releasePattern =
  /^TokenX-(\d+\.\d+\.\d+)-(mac|windows)\.(zip|exe)$/;
const published = new Map();
for (const [filename, details] of Object.entries(releases)) {
  const match = releasePattern.exec(filename);
  if (!match) continue;
  const [, version, platform] = match;
  const item = published.get(version) || {};
  item[platform] = {filename, details};
  published.set(version, item);
}

const version = [...published.keys()]
  .sort(compareSemver)
  .reverse()
  .find((candidate) => {
    const item = published.get(candidate);
    return item?.mac && item?.windows;
  });
if (!version) throw new Error("No complete public Mac and Windows release was found.");

const release = published.get(version);
const updatesMarkdown = readFileSync(
  resolve(productRoot, "FEATURE_UPDATES.md"),
  "utf8"
);
if (!updatesMarkdown.includes(version)) {
  throw new Error("The public release is missing from FEATURE_UPDATES.md.");
}
const copy = englishReleaseCopy[version];
if (!copy) {
  throw new Error(
    "English website copy is not configured for public release v" + version + "."
  );
}

const data = {
  version,
  releasedAt: copy.releasedAt,
  summary: copy.summary,
  downloads: {
    mac: {
      url:
        "https://auth.tokenx.dns.army/downloads/" +
        encodeURIComponent(release.mac.filename),
      filename: release.mac.filename,
      sizeBytes: release.mac.details.size
    },
    windows: {
      url:
        "https://auth.tokenx.dns.army/downloads/" +
        encodeURIComponent(release.windows.filename),
      filename: release.windows.filename,
      sizeBytes: release.windows.details.size
    }
  },
  updates: copy.updates
};

const outputPath = resolve(siteRoot, "public/site-data.json");
mkdirSync(dirname(outputPath), {recursive: true});
writeFileSync(outputPath, JSON.stringify(data, null, 2) + "\n");
console.log(
  "Generated public/site-data.json for published v" +
    version +
    " (product source is v" +
    productPackage.version +
    ")."
);
