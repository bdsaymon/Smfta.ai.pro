# AGENTS.md

> [!IMPORTANT]
> This project is independent (v4, 2026-11-30). There is no hosted AI
> gateway account, no hosted editor integration and no brokered cloud
> involved any more. Do not reintroduce the deleted third-party auth/editor
> integration — its packages, its `src/integrations/*` wrapper folder, its
> dot-folder at the repo root, its hosted-gateway env vars, or hosted-cloud
> wording. The backend is the user's own Supabase project and the user's own
> provider keys (see `SUPABASE_SETUP_BN.md` and `.env.example`).

## Project rules
- The imported SMFTA AI Pro app lives in `src/smfta/src` (UI) and `src/smfta/server` (API engine); keep their relative imports intact — server code imports shared helpers from `../src`.
- The API engine's original Express routers run unchanged through `src/smfta/server/runtime/express.ts` + `dispatch.ts`, mounted by `src/routes/api/$.ts`, `src/routes/auth.callback.ts` and `src/routes/preview.$projectId.ts`; add new endpoints as routers there rather than a second API style.
- Engine storage uses `runtime/sqlite.ts` (sql.js asm build, in-memory) in place of `node:sqlite`, because the edge runtime has no native SQLite or writable disk; engine state is per server instance and must not hold user data that needs to persist.
- User data (profiles, settings state, chat sessions) is stored in the user's own Supabase project tables `smfta_*` with owner-only RLS; the UI reaches them through `src/smfta/src/utils/supabaseClient.ts`, which wraps the generated client (`src/integrations/supabase/client.ts`, standard `@supabase/supabase-js` with `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`).
- Auth is direct Supabase Auth (email/password + Google OAuth via `supabase.auth.signInWithOAuth`); there is no brokered preview storage and no third-party auth wrapper. Cron pings authenticate with `SMFTA_CRON_SECRET` (see `src/integrations/supabase/cron-auth.ts`).
- The app UI is mounted client-only at `/` (lazy import after mount) because it reads browser storage during initialisation.
- tsconfig strict extras (index-signature access, unchecked index, exact optional) are off because the imported code was written against plain `strict`.
- Built-in SMFTA models (Flash/Pro/Ultra) now run on the server's own Gemini key (`GEMINI_API_KEY`) via direct Gemini/Groq calls, with the old free third-party endpoint (xrahat) and Pollinations as fallback — there is no keyless path through any hosted AI gateway any more. Do not change V1 provider, endpoint, API key, or fallback logic without permission.
- Shared website previews (`/preview/:id`) are stored in the `smfta_published_previews` table via the server admin client, because in-memory storage is lost between server instances and links broke on other devices.
- The API adapter rewrites the request host from forwarded/origin/referer headers (`resolvePublicOrigin`), because behind the hosting proxy the raw host is internal and OAuth links pointed at localhost.
- The SMFTA code workspace is a view inside the app at `/`; never change the browser address to open it, because the site router has no page for app-internal paths and shows a 404.
- Preserve explicit provider selections on save and dispatch; infer a vendor only for unset/built-in selections, because compatible services can share key prefixes.
- Build per-profile context limits and exact selected model IDs into ad-hoc provider configurations so chat and connection tests use the same constraints.
- Keep Settings controls in SettingsControls and persist edits through SettingsHub's sanitized commit path, so displayed values and chat requests stay consistent.
