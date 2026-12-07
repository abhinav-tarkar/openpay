import * as esbuild from "esbuild";
import { statSync } from "node:fs";

const watch = process.argv.includes("--watch");
const common = { bundle: true, minify: !watch, format: "iife", target: ["es2019"], sourcemap: watch ? "inline" : false, logLevel: "info" };
const builds = [
  { ...common, entryPoints: ["src/sdk.ts"], outfile: "dist/checkout.js" },
  { ...common, entryPoints: ["src/frame.ts"], outfile: "dist/frame.js" },
];
if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  for (const f of ["dist/checkout.js", "dist/frame.js"]) console.log(f, (statSync(f).size / 1024).toFixed(1) + " KB");
}
