// Bundles the Node server into dist-node/server.mjs. "cloudflare:workers" maps to a stub.
import { build } from "esbuild";
await build({
  entryPoints: ["src/node/server.ts"],
  outfile: "dist-node/server.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  alias: { "cloudflare:workers": "./src/node/workers-stub.ts" },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
console.log("dist-node/server.mjs");
