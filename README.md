# TokenX website

The TokenX product site lives on the website branch of the same repository as
the desktop client. The product and website stay independently deployable:

- main contains the TokenX client, services, release manifest, and documentation.
- website contains this React and Vite site.
- A Git worktree lets both branches appear side by side during development.

## Local development

Node.js 22.12 or newer is required.

~~~powershell
npm ci
npm run dev
~~~

The data generator discovers the main worktree automatically. If the product
checkout is elsewhere, provide its absolute path:

~~~powershell
$env:TOKENX_SOURCE_DIR = 'C:\path\to\tokenx-main'
npm run dev
~~~

Vite prints the local preview URL. The production preview is:

~~~powershell
npm run build
npm run preview
~~~

## Published release data

Before development and production builds, scripts/generate-site-data.mjs reads
the main branch's package.json, FEATURE_UPDATES.md, and
services/edgeone/src/releases.json. It writes public/site-data.json with this
schema:

~~~json
{
  "version": "3.1.1",
  "releasedAt": "2026-12-09",
  "downloads": {
    "mac": {
      "url": "https://auth.tokenx.dns.army/downloads/TokenX-3.1.1-mac.zip",
      "filename": "TokenX-3.1.1-mac.zip",
      "sizeBytes": 8906051
    },
    "windows": {
      "url": "https://auth.tokenx.dns.army/downloads/TokenX-3.1.1-windows.exe",
      "filename": "TokenX-3.1.1-windows.exe",
      "sizeBytes": 10359808
    }
  },
  "updates": []
}
~~~

The public version is selected from the highest complete Mac and Windows pair
in releases.json. The source package version is deliberately not used as the
latest download version, because product development can be ahead of the
published release.

The same generator copies the canonical TokenX wordmark and the Codex, Claude,
Grok, Antigravity, and WorkBuddy platform icons from main/assets into
public/brands. Website builds
therefore use the exact product assets rather than redrawn approximations.
English release copy is explicitly versioned in the generator so a future
release cannot silently publish untranslated source notes.

## Deployment

.github/workflows/deploy.yml checks out website and main separately, regenerates
the release data, builds dist, and deploys it to GitHub Pages. The default Pages
base path is /tokenx/. Set the repository variable TOKENX_SITE_BASE_PATH when a
custom domain or another path is chosen.

Every push to website deploys the site through GitHub Pages. The default public
address is https://xjin6.github.io/tokenx/. The workflow can also be started
manually through workflow_dispatch or called from another workflow.
