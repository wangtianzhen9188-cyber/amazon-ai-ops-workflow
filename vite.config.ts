import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 相对路径 base：支持部署到 GitHub Pages 等任意子路径（/amazon-ai-ops-workflow/）
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/assets": "http://127.0.0.1:8787"
    }
  },
  test: {
    environment: "jsdom",
    env: {
      TOKENLINK_DB_PATH: ":memory:"
    }
  }
});
