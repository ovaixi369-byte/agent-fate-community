// Standalone build: bundles the copied space client + copied server
// actions (running locally) into dist/ static files for the Android
// WebView shell and the Electron shell.
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, copyFileSync } from "node:fs";

// Assets are committed as .webp.b64 text (push channel is UTF-8 only);
// decode any missing .webp before bundling.
for (const f of readdirSync("src/assets")) {
  if (f.endsWith(".webp.b64")) {
    const target = `src/assets/${f.slice(0, -4)}`;
    if (!existsSync(target)) writeFileSync(target, Buffer.from(readFileSync(`src/assets/${f}`, "utf8"), "base64"));
  }
}

// Externalize webp assets as real files under dist/assets/ (3.0.3 perf):
// inlining 33 images as base64 made app.js 5.6MB, so the phone WebView
// parsed megabytes of image text before first paint. Imports now return
// a relative path; the browser decodes each image on demand. Packaging
// (APK assets / Electron files / CI) copies dist/assets alongside.
import { basename } from "node:path";
const webpExternal = {
  name: "webp-external",
  setup(build) {
    build.onLoad({ filter: /\.webp$/ }, (args) => {
      mkdirSync("dist/assets", { recursive: true });
      const name = basename(args.path);
      copyFileSync(args.path, `dist/assets/${name}`);
      return { contents: `export default "assets/${name}";`, loader: "js" };
    });
  },
};
import tailwind from "bun-plugin-tailwind";

// Force a single React copy: @ui-sdk/react (file: vendor dep) installs
// a nested react under node_modules/@ui-sdk/react/node_modules, and two
// React copies crash rendering ("Cannot read properties of null
// (reading 'useId')" — black screen in the APK). Redirect every
// react/react-dom import to the top-level copy.
const dedupeReact = {
  name: "dedupe-react",
  setup(build) {
    build.onResolve({ filter: /^react(-dom)?($|\/)/ }, (args) => ({
      path: Bun.resolveSync(args.path, process.cwd()),
    }));
  },
};

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

const result = await Bun.build({
  entrypoints: ["src/main.tsx"],
  outdir: "dist",
  target: "browser",
  // IIFE + classic <script> (not type="module"): module scripts are
  // CORS-blocked under file:// (Android WebView android_asset), which
  // left the APK on a black screen with only the title.
  format: "iife",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [dedupeReact, tailwind, webpExternal],
  naming: {
    entry: "app.[ext]",
    chunk: "[name]-[hash].js",
    asset: "assets/[name]-[hash].[ext]",
  },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const html = readFileSync("index.html", "utf8")
  .replace('<script src="./src/main.tsx" type="module"></script>',
    '<link rel="stylesheet" href="./app.css" />\n    <script src="./app.js" defer></script>');
writeFileSync("dist/index.html", html);
console.log("built dist/", result.outputs.map((o) => `${o.path} ${(o.size / 1024).toFixed(0)}KB`).join(", "));
