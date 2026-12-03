import esbuild from "esbuild";

const watch = process.argv.includes("--watch");

const shared = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron", "sql.js", "ws"],
  sourcemap: true,
  logLevel: "info",
};

const ctx = await esbuild.context({
  ...shared,
  entryPoints: {
    main: "src/main/index.ts",
    preload: "src/main/preload.ts",
    "live-socket-preload": "src/main/live-socket-preload.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
});

if (watch) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
