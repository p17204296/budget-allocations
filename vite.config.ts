import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const pdfDecoders = fileURLToPath(new URL("./node_modules/pdfjs-dist/wasm/", import.meta.url));

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      name: "pdfjs-decoders",
      apply: "build",
      async buildStart() {
        for (const name of await readdir(pdfDecoders)) {
          this.emitFile({ type: "asset", fileName: `pdfjs-wasm/${name}`, source: await readFile(path.join(pdfDecoders, name)) });
        }
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
