import bun from "@igloczek/astro-bun-adapter";
import solid from "@astrojs/solid-js";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: bun({ mode: "standalone" }),
  integrations: [solid()],
});
