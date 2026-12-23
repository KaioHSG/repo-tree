[![Release](https://img.shields.io/github/v/release/KaioHSG/repo-tree)](https://github.com/KaioHSG/repo-tree/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/KaioHSG/repo-tree/total)](https://github.com/KaioHSG/repo-tree/releases)
[![Hits](https://img.shields.io/jsdelivr/gh/hm/KaioHSG/repo-tree)](https://www.jsdelivr.com/package/gh/KaioHSG/repo-tree)

# Repo Tree

A vanilla HTML/CSS/JS GitHub repository browser. Renders READMEs as Markdown, displays source files with syntax highlighting, lists releases, and supports per-repository customization via CSS, HTML, JS, and config.

[![Online Demo](https://img.shields.io/badge/Demo-Available_Here-blue?style=for-the-badge)](https://kaiohsg.dev/repo-tree/)

---

## Getting Started

### 1. Copy the template

Download the `Repo-Tree-Template.zip` folder to your static server (GitHub Pages, Netlify, Vercel, NGINX, etc).

That's all you need: the template loads `repo-tree.min.js` from a CDN, and the library is **self-sufficient** - syntax-highlighting languages and themes are fetched from the same CDN `highlights/` folder **on demand** (only the first time a language/theme is used). You keep no language files in your repo.

For a **fully local** setup, download `repo-tree.min.js` + `Highlights.zip` from the release and place `highlights/` next to `repo-tree.min.js`. Then in `index.html`, replace the CDN `<script>` with the local file:

```diff
-<script src="https://cdn.jsdelivr.net/gh/KaioHSG/repo-tree@0.2.4/repo-tree.min.js" defer></script>
+<script src="./repo-tree.min.js" defer></script>
```

The bundle auto-detects its own location, so no config is needed. (Override with `CONFIG.langBase` / `CONFIG.stylesBase` for custom paths.)

If `repo-tree.min.js` cannot be found from any configured source (local or remote), the template shows a **503 Service Unavailable** screen instead of staying on the loading state. The same fallback is included in the demo page, so it works when both the CDN and local `/repo-tree.min.js` are unavailable. Since this is a static-site check, the 503 is shown in the page UI (and document title); the HTTP status still comes from the hosting server.

If you don't want to use the template, just add these two scripts to your existing HTML:

```html
<script src="./repo-tree/config.js" defer></script>
<script src="https://cdn.jsdelivr.net/gh/KaioHSG/repo-tree@0.2.4/repo-tree.min.js" defer></script>
```

### 2. Edit config.js

Edit `repo-tree/config.js`:

```js
const USER = 'your-username';
const CONFIG = {
  base: 'repo-tree/',         // base path for per-repo assets
  allowedRepos: [],           // [] = all; ["repo1","repo2"]
  excludeRepos: [],           // repos hidden from listing
  allowedExtensions: ['.md', '.txt'],
  excludeExtensions: [],
  highlightTheme: '1c-light', // highlight.js theme (from highlights/styles/)
  sanitize: true,             // sanitize HTML rendered from Markdown (see Security)
  showFileTree: true,         // show the file tree toggle/overlay panel
  snapshot: false,            // false | true (uses <base>/snapshot/) | custom URL/CDN
  // langBase: 'repo-tree/highlights/langs/',   // optional: custom language modules path
  // stylesBase: 'repo-tree/highlights/styles/', // optional: custom theme path
  extensionToLang: { '.md': 'markdown', '.js': 'javascript', ... }
};
const UI = {
  siteName: 'My Site',
  // ... all visible strings
};
```

### 3. Serve

```
https://yoursite.com/              → repository list
https://yoursite.com/?repo         → view a repository
https://yoursite.com/?repo/file    → view a specific file
```

---

## Per-repo customization

For a repo named `my-repo`, create files under `repo-tree/`:

### CSS (`css/`)

| File | Effect |
|---|---|
| `css/my-repo.std.css` | Replaces the global theme **entirely**. Removes `style.css` and applies only this one. |
| `css/my-repo.css` | Adds styles **on top** of the global theme (override). |

### HTML (`html/`)

| File | Effect |
|---|---|
| `html/my-repo.html` | Replaces the entire `#container` when viewing that repo. May include or omit standard elements (`#repo-title`, `#markdown-content`, `#releases`, etc). |

### JS (`js/`)

| File | Access to | Use case |
|---|---|---|
| `js/my-repo.cfg.js` | `_ui`, `_config` | Overrides properties via `Object.assign`. Example: `_ui.shields = { style: 'plastic' }` |
| `js/my-repo.js` | `UI`, `CONFIG`, `repoName`, `repoUrl` | Arbitrary code: DOM manipulation, console output, API calls. |

### Full example

```css
/* css/my-repo.std.css */
body { background: linear-gradient(135deg, #0f0c29, #1a0a2e); }
```

```js
// js/my-repo.cfg.js
_ui.shields = { style: 'flat', color: '00cec9' };
_config.highlightTheme = 'atom-one-dark';
```

```js
// js/my-repo.js
UI.siteName = 'Custom Title';
console.log('Loaded ' + repoName);
```

---

## URL formats

Short form (for file viewing inside a repository):

```
/?repo                 → repository page
/?repo/README.md       → specific file
/?repo/src/main.js     → file in subdirectory
```

Path slashes stay readable (not `%2F`); spaces and other special characters are still percent-encoded per path segment. Legacy links using `%2F` also keep working.

Long form (for filter query params on the listing page):

```
/?q=term&lang=javascript&sort=stars
```

---

## File tree

The file tree behavior is implemented inside `repo-tree.min.js`: it loads the tree on demand, handles cache/snapshot/API fallback, folder expansion, file links, persistence and open/close behavior. The core ships only the minimal CSS needed for it to work: the left overlay panel and collapsing folder children. The template therefore shows the tree with its basic layout and working folder dropdowns without extra styling.

The demo site adds the full look in `pages/style.css` as a GitHub-style sidebar toggled by the **Files** button in the toolbar next to the current file path. It starts collapsed; the open/closed choice is remembered in `localStorage`. Close it with its close button, a click outside, or `Esc`. When a file page is opened (including from the tree itself), the panel closes automatically on all pages, including the template. Set `CONFIG.showFileTree: false` to hide the button and tree entirely.

The HTML only needs the `#file-tree-toggle`, `#file-tree` and `#markdown-content` elements (plus the `.repo-tree-toolbar` / `.repo-tree-layout` wrappers if you want the default placement); attributes such as `type`, `class` or `aria-*` are not required. Missing mount elements are created automatically.

Nothing is loaded until the **Files** button opens the panel (or a remembered open state is restored). The tree is loaded on demand to save GitHub API quota:

- **Cached tree:** appears immediately from `localStorage`, with no request. After 24h it revalidates in the background with `If-None-Match` (a `304` does not consume quota) and keeps showing the cached copy if offline/rate-limited.
- **Snapshot tree:** if `CONFIG.snapshot` is enabled and the snapshot contains that repo's tree, opening the panel loads it from the static snapshot (no GitHub API call).
- **No tree yet:** opening the panel calls `GET /repos/{USER}/{repo}/git/trees/{branch}?recursive=1` (one request for the whole tree); on failure it shows a retry button.

Folders sort before files; the current file is highlighted and its parent folders expand automatically. Files respect `allowedExtensions` / `excludeExtensions` (blocked files are dimmed to 70% opacity in the tree and show the usual blocked message when opened). The default config excludes binaries, archives, audio/video, fonts, ebooks and image formats the viewer cannot render (e.g. `.zip`, `.pdf`, `.mp3`, `.mp4`, `.tiff`, `.heic`, `.ttf`, `.wasm`). Image files (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.bmp`, `.ico`, `.avif`, `.apng`) are rendered as an image instead of highlighted source code when opened, provided their extension is allowed. If GitHub marks the tree as truncated, a warning is shown and the partial listing still works.

---

## Optional static snapshot

By default the site calls the GitHub REST API from each visitor's browser (unauthenticated limit: 60 requests/hour per IP). For high-traffic sites, generate a static snapshot once and serve it from any host/CDN — visitors then make **zero** GitHub API calls for the repository list, releases and file trees (README and file contents still come from `raw.githubusercontent.com`, which does not use the API quota).

Enable it in `repo-tree/config.js`:

```js
CONFIG.snapshot = true; // uses <base>/snapshot/
// or point to an external CDN / bucket (CORS must allow GET):
CONFIG.snapshot = 'https://cdn.example.com/repo-tree-snapshot/';
```

If a snapshot file is missing or fails to load, Repo Tree silently falls back to the GitHub API and the existing cache.

### Generate a snapshot

`snapshot.min.mjs` is a dependency-free Node 18+ script that ships inside the template zip and is also available as a release asset / CDN file. Inside your site folder (where `repo-tree/config.js` lives):

```bash
node snapshot.min.mjs
# optional:
node snapshot.min.mjs --out repo-tree/snapshot --sections repos,releases,trees
# or run it directly from the CDN without saving it:
curl -fsSL https://cdn.jsdelivr.net/gh/KaioHSG/repo-tree@0.2.4/snapshot.min.mjs | node --input-type=module - --config repo-tree/config.js
```

In this repository, `npm run snapshot` refreshes the demo snapshot under `pages/repo-tree/snapshot/`.

It reads `USER`, `allowedRepos` and `excludeRepos` from `repo-tree/config.js` and writes:

```
repo-tree/snapshot/
  manifest.json        # generatedAt, user, available sections, counts
  repos.json           # compact public repo metadata
  releases/<repo>.json # compact release data (visible repos only)
  trees/<repo>.json    # recursive tree entries (visible repos only)
```

The output is written atomically: if the script fails, the previous snapshot stays untouched. If nothing changed (ignoring `manifest.json`'s `generatedAt`), the existing folder is kept.

#### Rate limits, checkpoints and concurrency

The generator knows the difference between a real permission error and a GitHub rate limit:

- **Short waits** (`403`/`429` with the reset up to `--max-wait`, default `300s`): it waits until the reset and retries in the same process. Time values accept seconds or suffixes (`--max-wait 5m`).
- **Longer waits**: it saves a checkpoint in `<out>.state/` and exits successfully with `Snapshot paused until ...`. A later run before the reset does nothing; after the reset it resumes from the exact repo/section and does **not** refetch completed work. Completed data is only published at the end, so the live snapshot never becomes partial.
- **Permission errors** (`403` with remaining quota, e.g. bad token) fail immediately instead of sleeping.
- Changing `USER`, repo filters, sections, output path or API URL invalidates the checkpoint automatically.

The state folder (`repo-tree/snapshot.state/` by default, configurable with `--state <dir>`) contains `state.json`, partial `work/` files and a `lock.json` heartbeat file. It is not part of the published snapshot, so do not deploy it. A second process on the same filesystem sees the active lock and exits without doing anything; stale locks are recovered after `--lock-ttl` (default `120s`). If a frequent cron is used to resume checkpoints, add `--interval <time>` (e.g. `24h`) so a completed snapshot is not regenerated on every tick; `--force` overrides it.

A token is optional but recommended for accounts with many repositories. Export a fine-grained, read-only token as `GITHUB_TOKEN` or `GH_TOKEN` (5,000 req/h instead of 60 req/h). The token is only used by the generator and is never written into the snapshot or served to visitors.

### Keep it updated on any host

- **GitHub Actions:** the included `Update Snapshot` workflow runs hourly (and on manual dispatch) using the repository `GITHUB_TOKEN` and the pinned `snapshot.min.mjs` generator loaded from the CDN. It needs no `npm install` or tests, commits only `pages/repo-tree/snapshot/` with `[skip ci]`, and triggers the Pages deploy workflow directly. `ci.yml` uses a `paths` allowlist (test-relevant files such as `src/**`, `template/**`, `test/**`, `test-support/**`, test-read demo files, built bundles and package files), so snapshot-only refreshes do not run the Node test suite. The workflow serializes runs with `concurrency`, restores/saves `pages/repo-tree/snapshot.state` through the Actions cache so paused checkpoints survive between runs, and passes `--max-wait 3900` so a normal hourly rate-limit reset is waited out inside the job.
- **Cloudflare Pages / Netlify / Vercel:** run `node snapshot.min.mjs` as a build step before publishing.
- **Nginx/VPS or any CI/cron:** run the script on a schedule and copy `repo-tree/snapshot/` to the webroot or object storage/CDN. Add `--interval 24h` if the cron fires more often than the snapshot should refresh (paused checkpoints still resume as soon as their reset time passes).

---

## Security

Repo content is fetched from `raw.githubusercontent.com` and injected with `innerHTML`, so it **never passes through GitHub's own server-side sanitizer**. Repo Tree compensates:

- **Markdown HTML is sanitized by default.** An allowlist pass (parsed in an inert `DOMParser`, so nothing runs while inspecting) drops `<script>`, event-handler attributes (`onerror`, `onclick`…), `javascript:`/`data:` URLs (except safe `data:image/*` on `<img>`), and unknown/embedded elements. Set `CONFIG.sanitize: false` only for content you fully trust.
- **Link/image URLs** are additionally checked at render time, so `CONFIG.sanitize: false` still won't produce `javascript:` links.

Two trust boundaries to keep in mind:

1. **Only display repositories you trust.** The sanitizer removes script-based attacks, but a README can still mislead, impersonate, or load arbitrary remote images.
2. **Per-repo assets execute as code.** `css/*.css` and `html/*.html` are injected, and `js/*.js` + `js/*.cfg.js` run via `new Function` — the whole point of the customization feature. Treat everything under `CONFIG.base` as trusted first-party content.

If you use a Content-Security-Policy, note that the per-repo JS feature requires `'unsafe-eval'`; a policy without it disables `js/*.js`/`*.cfg.js` but keeps everything else working.

---

## Building (minifying)

Generates `repo-tree.min.js`, the standalone `snapshot.min.mjs` generator (Node 18+), plus the self-sufficient `highlights/` assets (`highlights/langs/` language modules and `highlights/styles/` highlight.js themes):

```bash
npm install
npm run build
```

Or via GitHub Actions: run the `Build & Tag Release` workflow manually, or push a tag matching `v*.*.*` (e.g. `v0.2.4`). The workflow runs tests and the build, bundles the assets, and creates a GitHub Release with `Repo-Tree-Template.zip`, `Highlights.zip`, the bundle and the standalone snapshot generator. Manual dispatch also commits regenerated artifacts and creates/pushes the tag; tag pushes already contain the artifacts and tag, so the workflow only publishes the release.

> **Release note:** the tag must match `package.json`'s version (language/theme assets are served from the same CDN tag as the bundle). `npm run build` keeps the CDN version pins in `template/index.html`, `pages/index.html`, `.github/workflows/snapshot.yml` and the README in sync with `package.json` automatically. The workflow commits `repo-tree.min.js` + `snapshot.min.mjs` + `highlights/` itself - no need to pre-commit them.

---

## Testing

Unit tests cover the dependency-free units (`helper.js`, `utils.js`, `tree.js`, `sanitize.js`, `renderer.js`), API caching/rate-limit behavior, snapshot-first data loading, the snapshot generator end-to-end, and a syntax check that parses every `src/*.js` plus the built bundle and `snapshot.min.mjs`. They use the built-in `node:test` runner; the only dev dependency is `linkedom`, to provide a DOM for the sanitizer tests:

```bash
npm test
```

---

## Requirements

- **Static HTTP server** (any will do)
- **Modern browser** (Chrome / Firefox / Edge 2020+, ES2020 with `?.`, `defer/async/await`)
- npm + Node.js 18+ (build only)

---

## Tech Stack

- HTML5 + CSS3
- JavaScript (vanilla, no frameworks)
- [marked.js](https://marked.js.org/) - Markdown renderer
- [highlight.js](https://highlightjs.org/) - syntax highlighting
- [shields.io](https://shields.io/) - badges
- [esbuild](https://esbuild.github.io/) - minification (build tool)