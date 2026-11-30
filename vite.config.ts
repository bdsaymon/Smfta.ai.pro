// Standard Vite + TanStack Start config — plain Vite plugins only, no
// third-party config wrapper. Round 4 replacement for the previous hosted
// config wrapper. It preserves everything that wrapper wired for this project:
//   - TanStack devtools (mode "development" only), tanstackStart, viteReact,
//     tailwindcss, tsConfigPaths, nitro (node-server preset), VITE_* env
//     injection via define, @ path alias, React/TanStack dedupe, lightningcss
//     CSS transformer, optimizeDeps entries + pdfjs-dist exclusion, dev server
//     host 0.0.0.0:3000 + allowedHosts, and the dev-build keepNames tweak.
// Intentionally dropped — hosted-sandbox-only behaviour, unused here:
//   - sandbox detection (forced host :: / port 8080, header/proxy/cors
//     stripping, tool watch ignores), prerender pinning + document-set
//     publishing, prerender preview shim + exit watchdog, build-error
//     diagnostics, HMR gate, dev-server bridge, linked-dependencies fs
//     allow-list, /__l5e/assets-v1 proxy, dev SSR / server-fn error loggers.
import { defineConfig, loadEnv, type PluginOption, type UserConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import react from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";

if (process.argv.includes("build") && !process.argv.includes("development")) {
  process.env.NODE_ENV = "production";
}

export default defineConfig(async ({ command, mode }): Promise<UserConfig> => {
  const plugins: Array<PluginOption> = [];

  // TanStack devtools, dev-mode only (same options as before).
  if (mode === "development") {
    const { devtools } = await import("@tanstack/devtools-vite");
    plugins.push(
      devtools({
        logging: false,
        eventBusConfig: { enabled: false },
        enhancedLogs: { enabled: false },
        consolePiping: { enabled: false },
        removeDevtoolsOnBuild: false,
        injectSource: { enabled: true },
      }),
    );
  }

  plugins.push(tailwindcss());
  plugins.push(tsConfigPaths({ projects: ["./tsconfig.json"] }));

  plugins.push(
    ...tanstackStart({
      importProtection: {
        behavior: "error",
        client: {
          files: ["**/server/**"],
          specifiers: ["server-only"],
        },
      },
      // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
      // nitro/vite builds from this
      server: { entry: "server" },
    }),
  );

  // Nitro output adapter, build-only. Explicit node-server preset (the old
  // wrapper defaulted to cloudflare-module when no preset was given).
  if (command === "build") {
    plugins.push(nitro({ preset: "node-server" }));
  }

  plugins.push(react());

  // VITE_* env injection (same as before: statically defined so
  // both client and SSR bundles see them).
  const envDefine: Record<string, string> = {};
  const loadedEnv = loadEnv(mode, process.cwd(), "VITE_");
  for (const [key, value] of Object.entries(loadedEnv)) {
    envDefine[`import.meta.env.${key}`] = JSON.stringify(value);
  }

  return {
    define: envDefine,
    // NOTE: the old wrapper also set `esbuild: { keepNames: true }` for
    // dev builds, but that option is a no-op under Vite 8 (rolldown/oxc):
    // esbuild is not installed, and Vite 8's ESBuildOptions type has no
    // known properties without it. Dropped; the NODE_ENV define below is kept.
    ...(command === "build" && mode === "development"
      ? {
          environments: {
            client: {
              define: { "process.env.NODE_ENV": JSON.stringify("development") },
            },
          },
        }
      : {}),
    css: { transformer: "lightningcss" },
    resolve: {
      alias: { "@": `${process.cwd()}/src` },
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
      ],
      entries: ["src/router.tsx", "src/smfta/AppEntry.tsx"],
      exclude: ["pdfjs-dist"],
      ignoreOutdatedRequests: true,
    },
    server: {
      host: "0.0.0.0",
      port: 3000,
      allowedHosts: true,
      watch: {
        awaitWriteFinish: { stabilityThreshold: 1000, pollInterval: 100 },
      },
    },
    preview: {
      host: "0.0.0.0",
      port: 3000,
      allowedHosts: true,
    },
    plugins,
  };
});
