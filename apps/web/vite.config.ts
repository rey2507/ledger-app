import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  root: "apps/web",
  plugins: [
    react(),
    VitePWA({ registerType: "autoUpdate", manifest: { name: "Ledger App", short_name: "Ledger", start_url: "/", display: "standalone", theme_color: "#102a43", background_color: "#f5f7fa", icons: [] } })
  ],
  server: { port: 5173, proxy: { "/api": "http://localhost:3000" } }
});
