import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// The frontend talks to the backend through /api and never holds a backend
// origin of its own. The dev proxy keeps cookies and CORS out of the picture,
// and VITE_API_PROXY lets a LAN tester point at a colleague's backend.
const proxyTarget = process.env.VITE_API_PROXY ?? "http://localhost:4000";

export default defineConfig({
  base: "/sconnect/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/sconnect/api": {
        target: proxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/sconnect\/api/, "/api"),
      },
      "/crossrental/api": {
        target: proxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/crossrental\/api/, "/api"),
      },
      "/api": {
        target: proxyTarget,
        changeOrigin: true,
      },
      "/vp": {
        target: proxyTarget,
        changeOrigin: true,
      },
    },
  },
});