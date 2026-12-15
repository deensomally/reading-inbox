import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { feedProxyPath } from "./shared/reader-launch";
export default defineConfig({
  define: {
    __DEMO_ESSENCES__: JSON.stringify(
      Object.fromEntries(
        readdirSync(new URL("./public/demo/", import.meta.url))
          .filter((f) => f.endsWith(".json"))
          .flatMap((f) => {
            const edition = JSON.parse(
              readFileSync(
                new URL("./public/demo/" + f, import.meta.url),
                "utf8",
              ),
            );
            return edition.essence?.length
              ? [
                  [
                    f.slice(0, -5),
                    { revision: edition.bodyHash, text: edition.essence[0] },
                  ],
                ]
              : [];
          }),
      ),
    ),
  },
  server: {
    proxy: {
      [feedProxyPath]: {
        target: "http://127.0.0.1:" + (process.env.READING_BOX_PORT || "4318"),
        changeOrigin: false,
      },
    },
  },
  plugins: [
    react(),
    {
      name: "reader-content-policy",
      apply: "build",
      transformIndexHtml: {
        order: "post",
        handler(html) {
          const scripts = [
            ...html.matchAll(
              /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi,
            ),
          ];
          const hashes = scripts.map(
            ([, body]) =>
              "'sha256-" +
              createHash("sha256")
                .update(body.replaceAll("\r\n", "\n"))
                .digest("base64") +
              "'",
          );
          const csp = [
            "default-src 'self'",
            "script-src 'self' " + hashes.join(" "),
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data:",
            "connect-src 'self'",
            "object-src 'none'",
            "frame-src 'none'",
            "base-uri 'none'",
            "form-action 'self'",
          ].join("; ");
          return html.replace(
            "<head>",
            '<head><meta http-equiv="Content-Security-Policy" content="' +
              csp +
              '">',
          );
        },
      },
    },
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        name: "Reading Box",
        short_name: "Reading Box",
        description: "A local library with four reading depths.",
        start_url: "./",
        scope: "./",
        display: "standalone",
        background_color: "#9b4024",
        theme_color: "#9b4024",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api(?:\/|$)/],
        globPatterns: ["**/*.{js,css,html,svg,png,json,woff2}"],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    license: true,
    rollupOptions: {
      input: ["index.html", "api/open.html"],
      // Keep the stable client runtime reusable across reader upgrades.
      // Both bundles are preloaded and included in the offline shell.
      output: {
        manualChunks: {
          runtime: ["react", "react-dom/client", "dexie", "dexie-react-hooks"],
        },
      },
    },
  },
});
