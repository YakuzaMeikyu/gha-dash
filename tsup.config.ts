import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/cli.ts", "src/scale-pool.ts"],
  format: ["esm"],
  target: "node26",
  outDir: "dist",
  clean: true,
  sourcemap: true,
});
