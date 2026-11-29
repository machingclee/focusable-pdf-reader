import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

function pdfjsAssets(): Plugin {
  const require = createRequire(import.meta.url);
  const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const mounts = [
    { url: "/pdfjs/cmaps", dir: path.join(pdfjsRoot, "cmaps") },
    { url: "/pdfjs/standard_fonts", dir: path.join(pdfjsRoot, "standard_fonts") },
  ];

  const serve = (server: ViteDevServer) => {
    server.middlewares.use((req, res, next) => {
      const url = req.url?.split("?")[0] ?? "";
      for (const mount of mounts) {
        if (url === mount.url || url.startsWith(`${mount.url}/`)) {
          const relative = decodeURIComponent(url.slice(mount.url.length)).replace(/^\/+/, "");
          const file = path.resolve(mount.dir, relative);
          if (!file.startsWith(mount.dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            next();
            return;
          }
          res.setHeader("Content-Type", "application/octet-stream");
          fs.createReadStream(file).pipe(res);
          return;
        }
      }
      next();
    });
  };

  return {
    name: "pdfjs-assets",
    configureServer: serve,
    configurePreviewServer: serve,
    closeBundle() {
      const outDir = path.resolve("dist");
      for (const mount of mounts) {
        fs.cpSync(mount.dir, path.join(outDir, mount.url.slice(1)), { recursive: true });
      }
    },
  };
}

// Vite serves everything under `node_modules/.vite/deps/` as
// `max-age=31536000,immutable`, keyed by the `?v=` browser hash. That hash is
// built from the config, the lockfile and the dep *source paths*; it does not
// include the esbuild chunk names, and esbuild does not name shared chunks
// deterministically. Two identical optimize runs therefore hand out the same
// `?v=` while writing different `chunk-*.js` files.
//
// A webview then caches (for a year, immutable) a dep module that imports
// `./chunk-AAA.js` from one run, while the optimizer has since written
// `chunk-BBB.js`. The cached module keeps asking for a file that is gone, the
// dev server answers 504 "Outdated Optimize Dep", and because the URL — hash
// included — is identical on every request, reloading cannot clear it: the
// window stays blank with only that 504 in the console.
//
// `no-cache` keeps the cache but forces revalidation: Vite answers 304 while the
// body is unchanged and a fresh one as soon as the chunk names move. That is
// cheap, and it also repairs a cache that is already poisoned, because the
// revalidation is keyed on the content of the module that holds the stale import.
function revalidatingDepsCache(): Plugin {
  return {
    name: "revalidating-deps-cache",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0] ?? "";
        if (!url.startsWith("/node_modules/.vite/deps/")) {
          next();
          return;
        }
        // Vite sets the header through `res.setHeader`, later than this
        // middleware runs, so the setter itself has to hold the last word.
        const setHeader = res.setHeader.bind(res);
        res.setHeader = ((name: string, value: number | string | readonly string[]) => {
          if (String(name).toLowerCase() === "cache-control") value = "no-cache";
          return setHeader(name, value);
        }) as typeof res.setHeader;
        setHeader("Cache-Control", "no-cache");
        next();
      });
    },
  };
}

// Restart marker: the dev server re-reads this file and rebuilds its dependency
// cache, which is also the escape hatch when the cache is out of sync.
// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss(), pdfjsAssets(), revalidatingDepsCache()],
  define: {
    // @ts-expect-error process is a nodejs global
    __VITE_ROOT__: JSON.stringify(process.cwd().replace(/\\/g, "/")),
  },

  // The note editor (Monaco, KaTeX, the remark/rehype pipeline) is reached
  // through a dynamic import, so the dev server's dependency scanner does not
  // always see it on the first pass and would serve it unbundled.
  optimizeDeps: {
    include: [
      "react-markdown",
      "remark-gfm",
      "remark-math",
      "rehype-highlight",
      "rehype-raw",
      "rehype-katex",
      "katex",
      "monaco-editor",
      "@monaco-editor/react",
      "lucide-react",
      // Reached only through the editor chunk's dynamic import, so the scanner
      // listed it as *discovered* and re-optimized the whole set the first time
      // the notes editor opened. That run rewrote every `chunk-*.js` name while
      // `?v=` stayed put — the failure `revalidatingDepsCache` exists to absorb.
      "monaco-editor/languages/definitions/markdown/markdown.js",
      // `editorThemes.ts` asks Monaco what its themes resolve to, through the corners
      // that know: the theme service and the colour registry. They are listed here
      // because they have to be **the same modules** the `monaco-editor` entry above is
      // bundled from — a separately pre-bundled copy would carry its own service, which
      // has never heard of this app's themes, and every box would silently wear the
      // page's. One esbuild run with these as entries shares the modules between them,
      // and a production build resolves them to the same files anyway.
      "monaco-editor/editor/standalone/browser/standaloneServices.js",
      "monaco-editor/editor/standalone/common/standaloneTheme.js",
      "monaco-editor/platform/registry/common/platform.js",
      "monaco-editor/platform/theme/common/colorUtils.js",
    ],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: [
        "**/src-tauri/**",
        // The backend runs its own watcher (`bun --watch src/main.ts`, started by
        // `dev.sh` / `dev-win.ps1`) and writes `.*.bun-build` temp files into
        // `backend/` while it compiles. Vite watches the whole project root, so
        // it sees one of those appear and then tries to watch it while bun still
        // has it open. On Windows `fs.watch` answers EBUSY, and that arrives as
        // an `error` event on the FSWatcher with no handler — which kills vite.
        // Tauri is left polling :1420 ("Waiting for your frontend dev server to
        // start …"), or reports a failed `beforeDevCommand`, depending on where
        // the race landed. The backend is not part of the frontend bundle, so
        // there is nothing to watch there.
        "**/backend/**",
        // The same failure, other tools: an editor or the agent harness saving
        // atomically writes `.<name>.tmpdir/` next to the file and renames over
        // it. A dot-directory is never part of the bundle either.
        "**/.*/**",
      ],
    },
  },
}));
