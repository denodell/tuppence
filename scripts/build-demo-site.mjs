// Builds both demos into site/ for GitHub Pages: the main demo at the root,
// the React demo under react/.
//
// They're development builds, so React keeps its own performance tracks and
// the code stays readable in DevTools.
process.env.NODE_ENV = "development";

const { build } = await import("vite");
const { default: reactConfig } = await import("../demo/react/vite.config.js");

const root = new URL("..", import.meta.url).pathname;
const shared = { configFile: false, mode: "development", base: "./", logLevel: "warn" };
const unminified = { minify: false };

// The main demo uses an import map so it runs unbundled locally. Once Lit is
// bundled, the map points at files the site doesn't have, so it comes out.
const dropImportMap = {
  name: "drop-import-map",
  transformIndexHtml: (html) => html.replace(/<script type="importmap">[\s\S]*?<\/script>\n?/, ""),
};

// package.json says only dist/register.js has side effects, which is right
// for the package but would drop the React demo's `import "./nettle.js"`, so
// the Nettle components would never be defined.
const keepDemoSideEffects = {
  name: "keep-demo-side-effects",
  transform: (code, id) => (id.includes("/demo/") ? { code, moduleSideEffects: true } : null),
};

await build({
  ...shared,
  root: `${root}demo/web-components`,
  plugins: [dropImportMap],
  build: { ...unminified, outDir: `${root}site`, emptyOutDir: true },
});

await build({
  ...shared,
  ...reactConfig,
  plugins: [keepDemoSideEffects],
  build: {
    ...unminified,
    outDir: `${root}site/react`,
    emptyOutDir: true,
  },
});

console.log("Built site/");
