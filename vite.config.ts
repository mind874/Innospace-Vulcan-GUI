import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "shared"),
      "@renderer": path.resolve(__dirname, "src")
    }
  },
  server: {
    port: 5180,
    strictPort: true
  },
  build: {
    outDir: "dist-renderer"
  }
});
