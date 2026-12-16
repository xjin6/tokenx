import {readFileSync} from "node:fs";
import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Use the same generated release for first paint and the public JSON endpoint.
  define: {
    __TOKENX_RELEASE__: readFileSync(new URL("./public/site-data.json", import.meta.url), "utf8")
  },
  base: process.env.VITE_BASE_PATH || "/",
  build: {
    target: "es2022",
    sourcemap: true
  }
});
