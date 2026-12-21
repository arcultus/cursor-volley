import bun from "@igloczek/astro-bun-adapter";
import solid from "@astrojs/solid-js";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  compressHTML: true,
  build: {
    inlineStylesheets: "never",
  },
  adapter: bun({ mode: "standalone" }),
  integrations: [solid()],
  vite: {
    build: {
      target: "es2022",
    },
  },
});
