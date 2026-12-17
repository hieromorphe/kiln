import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  resolve: {
    alias: { "@": `${root}/src` },
  },
  ssr: {
    noExternal: true,
  },
  build: {
    ssr: fileURLToPath(new URL("./decimate-cli.ts", import.meta.url)),
    outDir: fileURLToPath(new URL("./electron", import.meta.url)),
    emptyOutDir: false,
    rollupOptions: {
      output: {
        entryFileNames: "decimate-worker.cjs",
        format: "cjs",
      },
    },
  },
});
