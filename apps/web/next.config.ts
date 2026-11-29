import { updateInitialEnv } from "@next/env";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

// One .env at the repo root serves every app; Next only reads apps/web/.env*. Calling
// loadEnvConfig() again is a no-op (it caches its first load), so parse the root file here and
// register it as part of the initial env, which Next restores whenever it reloads env files.
// Variables already set (CI, Vercel) always win.
const rootEnvFile = path.resolve(process.cwd(), "../../.env");
if (existsSync(rootEnvFile)) {
  const parsed = parseEnv(readFileSync(rootEnvFile, "utf8"));
  const missing = Object.fromEntries(
    Object.entries(parsed).filter(([key]) => process.env[key] === undefined),
  );
  Object.assign(process.env, missing);
  updateInitialEnv(missing);
}

const nextConfig: NextConfig = {
  // Not a full script policy: Next.js's inline scripts and Monaco's workers would need nonces.
  // These stop other sites framing the app and browsers guessing content types.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
          },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
        ],
      },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    resolveAlias: {
      // y-monaco 0.1.6 imports Monaco's pre-0.57 deep path. monaco-editor 0.57's exports map
      // ("./*" -> "./esm/vs/*.js") exposes the same module as "monaco-editor/editor/editor.api",
      // so point the old specifier there. Same file, so y-monaco shares our Monaco instance.
      "monaco-editor/esm/vs/editor/editor.api.js": "monaco-editor/editor/editor.api",
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
