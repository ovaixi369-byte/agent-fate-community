// Standalone build: bundles the copied space client + copied server
// actions (running locally) into dist/ static files for the Android
// WebView shell and the Electron shell.
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";

// Assets are committed as .webp.b64 text (push channel is UTF-8 only);
// decode any missing .webp before bundling.
for (const f of readdirSync("src/assets")) {
  if (f.endsWith(".webp.b64")) {
    const target = `src/assets/${f.slice(0, -4)}`;
    if (!existsSync(target)) writeFileSync(target, Buffer.from(readFileSync(`src/assets/${f}`, "utf8"), "base64"));
  }
}

// Embed webp assets as data URLs (single-file dist; bun's dataurl
// loader returns empty for .webp). Keeps APK/EXE/CI packaging trivial
// and the pushed bundle plain UTF-8.
const webpDataUrl = {
  name: "webp-dataurl",
  setup(build) {
    build.onLoad({ filter: /\.webp$/ }, (args) => ({
      contents: `export default "data:image/webp;base64,${readFileSync(args.path).toString("base64")}";`,
      loader: "js",
    }));
  },
};
import tailwind from "bun-plugin-tailwind";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

const result = await Bun.build({
  entrypoints: ["src/main.tsx"],
  outdir: "dist",
  target: "browser",
  format: "esm",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [tailwind, webpDataUrl],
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
    '<link rel="stylesheet" href="./app.css" />\n    <script src="./app.js" type="module"></script>');
writeFileSync("dist/index.html", html);
console.log("built dist/", result.outputs.map((o) => `${o.path} ${(o.size / 1024).toFixed(0)}KB`).join(", "));
