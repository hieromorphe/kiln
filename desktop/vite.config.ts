import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import pkg from "./package.json";

const root = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  publicDir: `${root}/public`,
  plugins: [tailwindcss(), react()],
  define: {
    "import.meta.env.VITE_KILN_VERSION": JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {
      "@": `${root}/src`,
    },
  },
  build: {
    outDir: "renderer",
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
});
