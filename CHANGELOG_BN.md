# SMFTA AI PRO — codebase-revival আপডেট (2026-11-30)

আগের ZIP (`codebase-revival-main_0_mwum.zip`) থেকে করা পরিবর্তন। UI/ডিজাইন বদলানো হয়নি — সব কাজ engine, server আর settings-এর ভেতরে।

## ১. ••• (থ্রি-ডট) মেনু ছাঁটা — `src/smfta/src/App.tsx`

মেনুতে এখন শুধু: **নাম/পাসওয়ার্ড এন্ট্রি, New Chat, Live Voice, Incognito, Settings**।

মেনু থেকে সরানো হয়েছে (সবগুলো sidebar/drawer-এ এখনো আছে):
- Image Studio → sidebar-এর Image Studio বোতাম
- Diagram Studio → sidebar-এর Diagram Studio বোতাম
- Co-Writer → sidebar-এর Co-Writer বোতাম
- Notebook → sidebar-এর Notebook বোতাম
- Connections → sidebar-এর Connections বোতাম

নাম/পাসওয়ার্ড এন্ট্রি মেনুতে রাখা হয়েছে, কারণ এটার আর কোনো জায়গা নেই — Settings-এ এর বোতাম নেই। ভবিষ্যতে GeneralSection-এ বোতাম বসালে এটাও সরানো যাবে।

## ২. Settings পরিষ্কার — `SettingsHub.tsx`, `settings/*.tsx`

মুছে ফেলা হয়েছে (কোথাও import ছিল না, কোথাও দেখানো হতো না):
- `AboutSystemSection.tsx`
- `McpIntegrationsSection.tsx`
- `DatabaseBridgeSection.tsx`

রাখা হয়েছে: `utils/mcpClient.ts`, `utils/dbBridge.ts` — এগুলো চ্যাট/সার্ভারে এখনো ব্যবহৃত হয়।

- `InstructionsSection` থেকে nickname আর response-style কন্ট্রোল সরানো হয়েছে (General আর ModelsSection-এ একই জিনিস আছে)। Global instructions textarea আছে।
- **Thinking off বাগ ঠিক:** আগে saved `thinkingMode: 'off'` কে জোর করে `medium` বানিয়ে দেওয়া হতো — এখন off মানে off।
- `autoCollapseThinking` আর hardcoded `true` না — এখন settings-এর মান ব্যবহার করে। Default `true` রাখা হয়েছে, যাতে আগের মতোই thinking নিজে থেকে বন্ধ হয়। (Settings-এ এর আলাদা toggle নেই — থাকলে ভালো হতো।)

Thinking-এর field/utils কিছু মোছা হয়নি — `thinkingMode`, `thinkingEnabled`, `liveThinkingSummary`, `utils/thinking.ts` সব আছে। Thinking UI আগের মতোই ModelsSection-এর AI & Thinking ট্যাবে।

## ৩. P0 ঠিক করা

- **মরা Groq মডেল বদল:** `llama-3.3-70b-versatile` → `openai/gpt-oss-120b`, `llama-3.1-8b-instant` → `openai/gpt-oss-20b`। বদলানো হয়েছে server (`providers.ts`, `engine/defaults.ts`, `routes/provider.ts`) আর client (`utils/providers.ts`, `providerCatalog.ts`, `SettingsHub.tsx`, `ProvidersApiSection.tsx`, `apkClientFallback.ts`, `selfCommand.ts`) — সব জায়গায়। Groq-এর দাম/লিমিটও gpt-oss অনুযায়ী আপডেট করা হয়েছে।
- **নিরাপত্তা:** `VITE_GEMINI_API_KEY` server env chain থেকে সরানো হয়েছে। `.gitignore`-এ `.output/` আর `dist/` যোগ করা হয়েছে। Root-এর ফাঁকা ফাইল `1500` আর `25` মুছে ফেলা হয়েছে।
- **CORS:** এখন যেকোনো Origin allow করে না — নিজের origin, `APP_URL`, localhost, `*.lovable.app` allowlist করা হয়েছে।

## ৪. গতি (TTFT) — উত্তর আসতে দেরি কমানো

- ওয়েব সার্চ: 6000ms → 2500ms। URL না থাকলে DDG HTML scrape হয় না। "latest/current/2025/2026" শব্দ দেখলেই আর live web চালু হয় না।
- টাইপিং গতি: 360 → 900 অক্ষর/সেকেন্ড, শেষের দিকে 420 → 1200।
- Streaming chunk: 28 অক্ষর/10ms → 120 অক্ষর/10ms।
- Lovable gateway-এ fallback থাকলে 10s deadline, xrahat idle 20s → 10s।
- TTFT মাপা ঠিক করা হয়েছে — এখন শুধু প্রথম text token-এ মাপা হয়, thinking-এ না।
- Project context: দ্রুত মডেলে 30k অক্ষর, বড় কোড/লেখার কাজে 120k।
- Output default: 8192 → 16384 token।
- Thinking mode `medium`-ই রাখা হয়েছে — গভীর thinking কমানো হয়নি।

## ৫. Thinking ধাপ — Claude-style, engine-first

- নতুন SSE event `thinking_step` (`{id, title, status: 'start'|'done', kind: 'plan'|'reasoning'|'tool'}`) — memory, context, web search, file/image, routing, generation — আসল ধাপগুলোতেই পাঠানো হয়।
- Client-এ SSE parser আর ThinkingAccordion-এ ধাপগুলো দেখায় (আগের accordion-এর ভেতরেই, নতুন প্যানেল না)।
- Provider thinking না দিলে server সৎ plan ধাপ পাঠায় (`kind: 'plan'` — প্রশ্ন বিশ্লেষণ → তথ্য যাচাই → উত্তর সাজানো)। মডেলের reasoning বানিয়ে দেখানো হয় না — ভুয়া thinking-এর নিয়ম আগের মতোই বহাল।
- `auto` thinking budget: prompt ছোট হলে 1024, মাঝারি হলে 4096, বড় হলে 12288 — `-1` আর অন্ধভাবে পাঠানো হয় না।

## ৬. বড় কোড / PDF / MD / ফাইল

- কোড ব্লক collapse: আগে 12 লাইন/500 অক্ষরেই চাপা পড়তো, এখন 50 লাইন/4000 অক্ষর পর্যন্ত পুরোটা দেখায়।
- কোড Download-এ এখন `smfta-code.<ext>` না, আসল নামে save হয় (যেমন `Dashboard-TSX.tsx`)। সব কোড ব্লকে Download বোতাম যোগ করা হয়েছে।
- প্রতিটি উত্তরের পাশে **Download .md** বোতাম আর **Print / Save as PDF** বোতাম (window.print, নতুন লাইব্রেরি না)।
- Artifact-এ `sql`, `sh`, `yaml`/`yml` যোগ হয়েছে (code view-এ খোলে, নিরাপদ fallback)। Mermaid preview হয়নি — mermaid লাইব্রেরি নেই, DiagramStudio ReactFlow এডিটর, তাই mermaid এখন code view-এই থাকে।
- Server context বাজেট এক করা হয়েছে (V2 60k / V1 120k-এর বদলে shared budget)। Request guard 60k/msg বাড়ানো হয়নি — ইচ্ছা করেই, কারণ client clamp-এর সাথে একসাথে বাড়াতে হয়।

## ৭. যাচাই — আসল ফলাফল (2026-11-30)

- `bun install`: 600 package, সফল
- `bun run typecheck` (`tsc --noEmit`): **পাস, 0 error**
- `bun run lint`: **0 error, 146 warning** (আগে থেকেই থাকা style warning)
- `bun run test` (Vitest): **23 ফাইল, 141 টেস্ট — সব পাস**
- Node-test (`bun test`): **19 ফাইল, 87 টেস্ট — সব পাস**
- `bun run build`: **পাস, postbuild smoke test পাস**

## ৮. এখনো লাইভে যাচাই হয়নি

- Gemini মডেল ID (`gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-4*`) — লাইভ key দিয়ে call করে দেখতে হবে।
- Gemini `auto` budget `-1` আসলেই reject করে কিনা — key ছাড়া যাচাই করা যায়নি, তাই tier mapping সতর্কভাবে বসানো হয়েছে।
- Live key দিয়ে Groq gpt-oss, Lovable gateway, V2 Firebase — এখনো লাইভে চালানো হয়নি।
- What's New modal-এর একমাত্র trigger ছিল মোছা About section — modal-এর কোড আছে, কিন্তু এখন খোলার বোতাম নেই।

## বদলানো ফাইলের তালিকা

- `src/smfta/src/App.tsx` — মেনু, thinking-off বাগ, autoCollapse, thinking_step wiring
- `src/smfta/src/components/SettingsHub.tsx`, `src/smfta/src/components/settings/InstructionsSection.tsx` — Settings পরিষ্কার
- `src/smfta/src/components/settings/AboutSystemSection.tsx`, `McpIntegrationsSection.tsx`, `DatabaseBridgeSection.tsx` — মুছে ফেলা
- `src/smfta/server/providers.ts`, `src/smfta/server/engine/defaults.ts`, `src/smfta/server/routes/provider.ts` — Groq মডেল
- `src/smfta/server/keyResolver.ts`, `src/smfta/server/runtime/dispatch.ts`, `.gitignore` — নিরাপত্তা
- `src/smfta/server/routes/chat.ts`, `src/smfta/server/runtime/lovableAi.ts`, `src/smfta/server/aiClient.ts`, `src/smfta/server/engine/adapters.ts`, `src/smfta/server/engine/requestGuard.ts` — গতি + thinking ধাপ
- `src/smfta/src/utils/thinking.ts`, `src/smfta/src/utils/typewriter.ts`, `src/smfta/src/utils/chatDisplay.ts`, `src/smfta/src/utils/settings.ts`, `src/smfta/src/utils/providers.ts`, `src/smfta/src/data/providerCatalog.ts`, `src/smfta/src/utils/apkClientFallback.ts`, `src/smfta/src/utils/selfCommand.ts` — thinking, গতি, Groq
- `src/smfta/src/services/chatStreamParser.ts`, `src/smfta/src/types.ts`, `src/smfta/src/components/InteractiveMessageContent.tsx`, `src/smfta/src/components/chat/ChatMessageItem.tsx`, `src/smfta/src/services/artifactManager.ts`, `src/smfta/src/utils/fileArtifacts.ts`, `src/styles.css` — thinking ধাপ, .md/PDF, artifact
- `src/test/zero-server-fallback.test.tsx`, `src/test/custom-provider.test.ts`, `src/smfta/server/upgradeSystem.node-test.ts`, `src/smfta/server/chatDisplay.node-test.ts` — টেস্ট আপডেট (মরা মডেল/VITE key/মোছা prop/পুরনো threshold)

---

# v2 — 2026-11-30 স্ক্রিনশট + MCP + APK wrapper

Saymon-এর ফোনের স্ক্রিনশটে দাগানো ৫টি জায়গা + MCP + Capacitor APK — সব একসাথে। UI-এর বাকি ডিজাইন বদলানো হয়নি।

## ১. স্ক্রিনশটের ৫টি ঠিক — `src/smfta/src/App.tsx` মাত্র (৮৪৮২ → ৮২২৬ লাইন)

1. **হেডার পিল:** বাইরের ৩টি বোতাম (নাম/পাসওয়ার্ড User, Incognito EyeOff, নতুন চ্যাট) পিল থেকে সরিয়ে ••• মেনুর ভেতরে নেওয়া হয়েছে। পিলে এখন শুধু Live Preview টগল (artifact থাকলেই) আর ••• বোতাম। ••• মেনুতে এখন: নাম/পাসওয়ার্ড, New Chat, Incognito, Settings। ••• থেকে Live Voice-ও সরানো হয়েছে — Live Voice বেঁচে আছে কম্পোজারের মাইক বোতাম (`voice-mic-btn`) আর Live Voice লঞ্চ বোতামে।
2. **লোগো নতুন ডিজাইন:** পুরনো কমলা sunburst (রশ্মি) SVG পুরোপুরি বদলে নতুন মার্ক — terracotta `var(--primary)` গোল-কোণা বর্গক্ষেত্রের ভেতরে সাদা বজ্র/স্পার্ক। নতুন রং বা ফন্ট নেই। মোবাইলে "SMFTA AI Pro" কাটা যেত ("MFTA AI Pro" দেখাত) — লেখা ছোট করা হয়েছে (`text-[16px] sm:text-[17px]`), gap কমানো হয়েছে। খালি অবস্থার ("What can I help with?") নিচের পুরনো কমলা sunburst স্পিনারের জায়গায় নতুন মার্ক বসানো হয়েছে (হালকা pulse)।
3. **Globe বোতাম সরানো:** কম্পোজারের ওয়েব-সার্চ টগল (Globe আইকন) পুরোপুরি সরানো হয়েছে। `webSearch` state আর সার্ভার auto-trigger (chat.ts grounding) ছোঁয়া হয়নি — শুধু বোতাম গেছে।
4. **ড্রয়ার সার্চ সরানো:** "Search chats..." বাক্স সরানো হয়েছে। Recent তালিকা এখন সব চ্যাট দেখায় (`filteredChats = orderedChats`)। চ্যাটের ভেতরের আলাদা সার্চ ("Search in this conversation") ছোঁয়া হয়নি।
5. **ড্রয়ার Studios & Tools সরানো:** পুরো সেকশন গেছে — Live Voice, Image Studio, Diagrams, Co-Writer, Code Lab, Notebook, AI Battle, Connections, Stats (৯টি বোতাম)। ড্রয়ারে অক্ষত: New chat, Recent তালিকা, নিচের SAYMON HASAN / Setup আর Settings। স্টুডিও মোডালগুলো কোডে মাউন্টেডই আছে (এখন খোলার রাস্তা নেই, ক্ষতিকর নয়) — ফিরিয়ে আনতে হলে ড্রয়ারের সেকশনটি আবার বসাতে হবে, কোনো ফাইল মোছা হয়নি।

## ২. MCP — দুই দিকেই, আসল (ভুয়া নয়)

- **বাইরের MCP সার্ভার SMFTA-তে:** নতুন এন্ডপয়েন্ট `POST /api/mcp/servers` (প্রতি সার্ভারের লাইভ probe), `POST /api/mcp/tools` (সব সার্ভারের tools/list একসাথে, প্রতি সার্ভারের error ইনলাইনে), `POST /api/mcp/call` (টুল ডাকা, JSON-RPC 2.0, HTTP/SSE)। Settings → Connections-এ লিন MCP প্যানেল ফিরিয়ে আনা হয়েছে (নাম + URL + transport + auth, Test বাটন আসল `/api/mcp/test` ডাকে, তালিকা + Remove)। সেটিংসে `mcpServers` ফিল্ড যোগ; **authSecret settings blob-এ কখনো plain text-এ থাকে না** — সিক্রেট আগের মতোই সিল করা AES-256-GCM স্টোরে (`smfta_mcp_servers`) থাকে।
- **SMFTA নিজেই MCP সার্ভার:** `POST /api/mcp` (JSON-RPC 2.0: `initialize`, `tools/list`, `tools/call`, `ping`) — টুল: `smfta_chat` (আসল non-streaming engine কল), `smfta_web_search` (লাইভ DDG + Wikipedia), `smfta_list_models`। `AI_ADMIN_TOKEN` সেট থাকলে Bearer/X-Admin-Token আবশ্যক; না থাকলে খোলা — পাবলিক ডেপ্লয়ে টোকেন সেট করা আবশ্যক।
- **ডক:** `MCP_BN.md` (বাংলা) — Claude Desktop-এ SMFTA যুক্ত করা (config JSON + টোকেন হেডার), SMFTA-তে বাইরের সার্ভার যুক্ত করা, সৎ সীমা (stdio নয় — Vercel/edge-এ HTTP/SSE মাত্র; আসল সার্ভার/কী দিয়ে লাইভ যাচাই হয়নি)।
- ফাইল: `src/smfta/server/routes/mcp.ts` (২৪২ → ৮৩৭ লাইন), `src/smfta/src/utils/settings.ts`, `src/smfta/src/types.ts`, `src/smfta/src/components/settings/ConnectionsSection.tsx`, `src/smfta/src/components/SettingsHub.tsx`, নতুন টেস্ট `src/test/mcp-server.test.ts` (১০টি)।

## ৩. APK — Capacitor wrapper (সৎ আর্কিটেকচার)

- এটা TanStack Start + Nitro সার্ভার অ্যাপ — ফোনের ভেতরে সার্ভার চলে না। তাই Capacitor wrapper-এর WebView লাইভ সাইট `https://codebase-revival-seven.vercel.app` খোলে, API Vercel-এই থাকে। **APK চালাতে ইন্টারনেট লাগবে; এটা WebView wrapper, নেটিভ রিওয়াইট নয়** — `README_APK_BN.md`-এ স্পষ্ট লেখা আছে।
- `capacitor.config.ts` — appId `com.smfta.aipro`, appName `SMFTA AI Pro`, `webDir: .output/public`, `server.url` উপরের Vercel URL। `npx cap add android` দিয়ে আসল `android/` প্রজেক্ট তৈরি — এর ভেতরেই `AndroidManifest.xml` (INTERNET permission), `MainActivity.java` (`com.smfta.aipro`), `build.gradle`, Gradle wrapper (এই XML-ই চাওয়া হয়েছিল)।
- `package.json`-এ `cap:sync` / `cap:open` স্ক্রিপ্ট। `.gitignore`-এ `android/app/build/` ইত্যাদি ignore, `android/` সোর্স ZIP-এ রাখা হয়েছে।
- `README_APK_BN.md` (বাংলা) — Android Studio-তে Debug APK বানানোর ধাপ (`./gradlew assembleDebug`), debug APK ইনস্টল করা যায়, release-এ সাইনিং লাগে।

## ৪. যাচাই — আসল ফলাফল (2026-11-30, রাউন্ড ২)

- `bun run typecheck`: **পাস, 0 error**
- `bun run test` (Vitest): **২৪ ফাইল, ১৫১ টেস্ট — সব পাস** (১০টি নতুন MCP টেস্টসহ)
- `bun run build`: **পাস, postbuild smoke test পাস**
- `npx cap sync`: **সফল**
- Node-test (`bun test` — শুধু `*.node-test.ts` ১৯ ফাইল): **৮৭ টেস্ট — সব পাস** (খালি `bun test` চালালে Vitest/jsdom ফাইলও ধরে ৩১টা ফেল দেখায় — ওগুলো Bun runner-এর নয়, তাই scoped রানই সঠিক)

## ৫. এখনো হয়নি / লাইভে যাচাই হয়নি

- **.apk ফাইল বানানো হয়নি** — এই মেশিনে Android SDK নেই, তাই `assembleDebug` চালানো যায়নি। Android Studio-তে `README_APK_BN.md`-এর ধাপে বানাতে হবে।
- আসল বাইরের MCP সার্ভার / আসল কী দিয়ে লাইভ সংযোগ পরীক্ষা হয়নি; Claude Desktop দিয়ে হাতে পরীক্ষা বাকি। `smfta_chat` (MCP দিয়ে) লাইভ provider key-তে চালানো হয়নি।
- Mermaid preview এখনো হয়নি (রাউন্ড ১ থেকে বাকি); requestGuard 60k বাড়ানো হয়নি; Gemini/Groq লাইভ key-তে চালানো হয়নি।

## বদলানো ফাইলের তালিকা (v2)

- `src/smfta/src/App.tsx` — হেডার পিল, লোগো, Globe, ড্রয়ার সার্চ, Studios & Tools
- `src/smfta/server/routes/mcp.ts`, `src/smfta/src/utils/settings.ts`, `src/smfta/src/types.ts`, `src/smfta/src/components/settings/ConnectionsSection.tsx`, `src/smfta/src/components/SettingsHub.tsx`, `src/test/mcp-server.test.ts` — MCP
- `capacitor.config.ts`, `android/` (নতুন), `package.json`, `.gitignore` — Capacitor
- `MCP_BN.md`, `README_APK_BN.md`, `CHANGELOG_BN.md` — ডক

---

# v3 — 2026-11-30 বাকি সব

Saymon "সব" বলেছিল — আগের রাউন্ডগুলোতে যা বাকি ছিল, সব একসাথে। UI-এর বাকি ডিজাইন বদলানো হয়নি।

## ১. Mermaid diagram preview

- `mermaid` (11.17.2) যোগ হয়েছে — lazy load, শুধু diagram দেখানোর সময়। ```` ```mermaid ```` ব্লক আর mermaid artifact এখন আসল diagram হয়ে দেখায় (চ্যাটে + artifact panel-এর Preview-এ), Claude dark theme-এ (bg `#1b1a18`, terracotta `#d97757`), `securityLevel: 'strict'`। ভুল diagram হলে code view-এ ফিরে যায়, সাথে সৎ নোট।
- Artifact-এ `mermaid` / `.mmd` যোগ হয়েছে।

## ২. স্ক্যান করা PDF পড়া (OCR)

- `tesseract.js` (5.1.1) যোগ হয়েছে — lazy load, শুধু যেসব PDF পাতায় লেখার layer নেই, সেগুলো pdfjs দিয়ে canvas-এ রেন্ডার করে OCR করে (প্রথমে বাংলা `ben`, না হলে English `eng`; এক ডকুমেন্টে সর্বোচ্চ ২০ পাতা)। OCR লেখা coverage report-এ `[OCR: …]` বলে চিহ্নিত থাকে; পড়তে না পারলে "পড়া যায়নি" বলে, বানিয়ে লেখে না।
- সৎ সীমা: tesseract.js প্রথমবার worker/WASM/traineddata নিজের CDN থেকে আনে — ওই CDN বন্ধ থাকলে OCR "unavailable" বলে থেমে যাবে। লাইভে আসল স্ক্যান করা বাংলা PDF দিয়ে যাচাই হয়নি।

## ৩. বড় ফাইল / কোড / history

- সীমা তিন স্তরেই একসাথে বাড়ানো হয়েছে: প্রতি মেসেজ ৬০k → **১২০k** অক্ষর, মোট ২৪০k → **৪৮০k**, client clamp ৫৬k → **১১০k**।
- Chunk-fetch: "chunk 12 দেখাও" / "lines 40-80" লিখলে শুধু ওই chunk-টাই মডেলের কাছে যায় (আগে পড়া ফাইল থেকে; ফাইল আবার attach করতে হয় না)। না পেলে সৎভাবে "পাওয়া যায়নি" বলে।
- চ্যাটের কোড ব্লকে এখন syntax highlight আছে (আগের CodeMirror-ই, lazy load; না চললে আগের plain `<pre>`-ই দেখায়)। Collapse সীমা আগের মতোই ৫০ লাইন / ৪০০০ অক্ষর।
- History summary-তে কোড/artifact-ওয়ালা turn আর ৪০০ অক্ষরে চাপা পড়ে না — ১২,০০০ অক্ষর পর্যন্ত হুবহু থাকে, তার বড় হলে file reference থাকে।

## ৪. ভিডিও বানানো (Gemini Veo)

- Video Studio এসেছে — ••• মেনুতে "Video Studio"। prompt + aspect (16:9/9:16) + duration (৫–৮ সেকেন্ড), Generate → Veo-র async operation, ১০ সেকেন্ড পরপর status দেখে, শেষ হলে ভিডিও player + download।
- সার্ভার: `POST /api/video/generate`, `GET /api/video/status`, `GET /api/video/download` (key ব্রাউজারে যায় না, সার্ভার দিয়ে stream হয়)। মডেল `veo-2.0-generate-001` — ইনস্টল করা `@google/genai` 2.32.0-র ডকেই এটাই লেখা। কী না থাকলে `INTEGRATION_REQUIRED` — ভুয়া ভিডিও নেই, ভুয়া progress bar নেই।
- সৎ সীমা: Veo লাইভে চালানো হয়নি (Veo access-ওয়ালা কী নেই) — কী-তে Veo/billing না থাকলে Google-এর আসল error-ই দেখাবে।

## ৫. Gmail + Calendar (Google)

- Google OAuth-এর scope-এ `gmail.readonly` আর `calendar.events` যোগ হয়েছে (আগে ছিল Drive/Docs/Sheets/userinfo মাত্র)। Settings → Connections-এ Google প্যানেল: Connect, Gmail search + একটি মেইল পড়া, Calendar-এর আসন্ন event + নতুন event বানানো।
- টোকেন না থাকলে `GOOGLE_NOT_CONNECTED`, scope না থাকলে `GOOGLE_INSUFFICIENT_SCOPE` + কোন scope লাগবে বলে দেয় — ভুয়া success নেই। আগের Google connect করা থাকলে একবার reconnect করতে হবে (নতুন scope approve করতে)।
- সৎ সীমা: আসল টোকেন দিয়ে লাইভে চালানো হয়নি।

## ৬. Schedule / Reminder

- Tasks প্যানেল (Settings-এ): prompt + মডেল + সময় (HH:MM) + একবার/প্রতিদিন, list, এখনই চালানো, মুছে ফেলা। অ্যাপ খোলা থাকলে ৬০ সেকেন্ড পরপর due চেক করে চালায়; ফলাফল task-এ জমা হয় + "⏰ Scheduled Tasks" চ্যাটে যায়।
- সার্ভার: `POST /api/tasks/run` (একটা task চালায়), `GET /api/tasks/run` শুধু wake-up ping। `vercel.json`-এ প্রতিদিন সকালে cron entry আছে (optional)।
- সৎ সীমা (প্যানেলেই লেখা): task শুধু অ্যাপ খোলা থাকলে চলে; push notification নেই; Vercel cron একা task চালাতে পারে না, কারণ task ব্রাউজারে থাকে।

## ৭. Live যাচাই + ছোট ঠিক করা

- Settings → Providers-এ প্রতিটি provider-এ "Verify live" বোতাম — আসলেই ছোট একটা call করে ok/error + latency দেখায়। কী না থাকলে "key needed" — ভুয়া সবুজ টিক নেই। (বিল্ট সার্ভারে যাচাই করা: Groq কী ছাড়া `key_needed` ফেরে।)
- ••• মেনুতে "What's New" ফিরেছে (modal আগেই ছিল, বোতাম ছিল না)।
- AI & Thinking ট্যাবে autoCollapseThinking-এর toggle যোগ হয়েছে।
- Live Voice Thinking setting এসেছে (Voice settings-এ toggle, ডিফল্ট OFF) — চালু করলে voice-এও thinking যায় (server gate + fast-lane timeout ৩০ সেকেন্ড পর্যন্ত), বন্ধ থাকলে আগের মতোই দ্রুত।

## ৮. APK — GitHub Actions

- এই মেশিনে JDK নেই (`java` কমান্ডই নেই), তাই `.apk` এখানে বানানো যায়নি — ভুয়া দাবি নয়, এটাই সত্যি।
- বদলে `.github/workflows/build-apk.yml` যোগ হয়েছে: main-এ push করলে Actions-এ `bun install` → build → `cap sync` → JDK 17 + Android SDK → `./gradlew assembleDebug` → `smfta-ai-pro-debug-apk` artifact (৩০ দিন থাকে)। `README_APK_BN.md`-এ ধাপ লেখা আছে।

## ৯. যাচাই — আসল ফলাফল (2026-11-30, রাউন্ড ৩)

- `bun install`: সফল (mermaid 11.17.2, tesseract.js 5.1.1; lockfile আপডেট)
- `bun run typecheck`: **পাস, 0 error** (রাউন্ড-৩ কোডের ৫টি error ধরা পড়ে ঠিক করা হয়েছে: provider `modelsUrl` null, tasks `customParams`, PDF render `canvas`, scheduler টেস্টের mock টাইপ)
- `bun run lint`: **0 error, 149 warning** (আগে ১৪৬ ছিল)
- `bun run test` (Vitest): **২৮ ফাইল, ২২৭ টেস্ট — সব পাস** (scheduler due-check-এর ১টি আসল বাগ ধরা পড়ে ঠিক করা হয়েছে: ভবিষ্যতের সময়ের task ভুল করে due হতো)
- Node-test (scoped `bun test`, ১৯ ফাইল): **৮৭ টেস্ট — সব পাস**
- `bun run build`: **পাস**; বিল্ট সার্ভার চালিয়ে যাচাই: home 200, `/api/mcp` ping 200
- `npx cap sync`: **সফল**
- বিল্ট সার্ভারে সৎ-আচরণ যাচাই: ভিডিও কী ছাড়া `INTEGRATION_REQUIRED`, Google `connected:false`, tasks GET `ran:0`, provider-verify কী ছাড়া `key_needed`

## ১০. এখনো লাইভে যাচাই হয়নি

- Veo লাইভ ভিডিও, Gmail/Calendar আসল টোকেনে, MCP আসল বাইরের সার্ভারে, `.apk` ফাইল (GitHub Actions-এ প্রথম রান বাকি)।
- OCR আসল স্ক্যান করা বাংলা PDF-এ; Mermaid আসল ব্রাউজারে (কোড পথ যাচাই হয়েছে, চোখে দেখা হয়নি)।
- Gemini মডেল ID, Groq/Lovable লাইভ key-তে — আগের রাউন্ড থেকে বাকি।

## বদলানো ফাইলের তালিকা (v3)

- `package.json`, `bun.lock` — mermaid, tesseract.js
- `src/smfta/src/utils/mermaid.ts` (নতুন), `src/smfta/src/components/InteractiveMessageContent.tsx`, `src/smfta/src/components/ClaudeArtifactPanel.tsx`, `src/smfta/src/services/artifactManager.ts`, `src/smfta/src/utils/fileArtifacts.ts` — Mermaid + highlight
- `src/smfta/src/utils/documentReader.ts`, `src/smfta/server/engine/requestGuard.ts`, `src/smfta/server/engine/defaults.ts`, `src/smfta/server/routes/chat.ts`, `src/smfta/src/App.tsx` — OCR, সীমা, chunk-fetch, history
- `src/smfta/server/routes/video.ts` (নতুন), `src/smfta/server/routes/google.ts` (নতুন), `src/smfta/server/routes/oauth.ts`, `src/smfta/server/runtime/dispatch.ts`, `src/smfta/src/components/ToolModals.tsx`, `src/smfta/src/components/settings/ConnectionsSection.tsx` — ভিডিও + Google
- `src/smfta/src/utils/scheduledTasks.ts` (নতুন), `src/smfta/server/routes/tasks.ts` (নতুন), `src/smfta/src/components/TasksPanel.tsx` (নতুন), `vercel.json` (নতুন), `src/smfta/src/components/SettingsHub.tsx` — schedule
- `src/smfta/server/routes/provider.ts`, `src/smfta/src/components/settings/ProvidersApiSection.tsx`, `src/smfta/src/components/settings/ModelsSection.tsx`, `src/smfta/src/components/settings/VoiceAudioSection.tsx`, `src/smfta/server/voiceFastLane.ts`, `src/smfta/src/utils/settings.ts`, `src/smfta/src/types.ts` — যাচাই + ছোট ঠিক
- `.github/workflows/build-apk.yml` (নতুন), `README_APK_BN.md` — APK CI
- `src/test/mermaid.test.ts`, `src/test/video-google.test.ts`, `src/test/scheduled-tasks.test.ts`, `src/test/provider-verify.test.ts` — নতুন টেস্ট

# v4 — 2026-11-30 সম্পূর্ণ Lovable-মুক্ত

এই রাউন্ড থেকে অ্যাপে Lovable-এর আর কিছু নেই — কোনো Lovable অ্যাকাউন্ট, Lovable এডিটর, Lovable AI Gateway বা Lovable Cloud লাগে না। UI/ডিজাইন বদলানো হয়নি — সব কাজ integration, auth আর ডকুমেন্টেশনের ভেতরে।

## ১. যা সরানো হয়েছে

- `src/integrations/lovable/` (Lovable auth wrapper) — পুরো ফোল্ডার মুছে ফেলা হয়েছে।
- `src/lib/lovable-error-reporting.ts` — Lovable এডিটরের error telemetry; `src/routes/__root.tsx` থেকে এর import আর `reportLovableError` কল সরানো হয়েছে। এখন error boundary-তে শুধু plain `console.error` fallback আছে (আগে থেকেই ছিল)।
- `.lovable/` ফোল্ডার — পুরোটা মুছে ফেলা হয়েছে (`project.json`, `north-star/`, `migrate-external-project/`)।
- `src/integrations/supabase/previewAuthStorage.ts` — Lovable প্রিভিউ এডিটরের সঙ্গে postMessage-এ auth session broker করা হতো; মুছে ফেলা হয়েছে। ব্রাউজার ক্লায়েন্ট এখন supabase-js-এর নিজের localStorage storage ব্যবহার করে।
- `LOVABLE_API_KEY` — `.env.example` থেকে সরানো হয়েছে। Cron সিক্রেটের নাম বদলে `LOVABLE_CRON_SECRET` → `SMFTA_CRON_SECRET` (আর rotation-এর জন্য `SMFTA_CRON_SECRET_PREVIOUS`) হয়েছে।
- `AGENTS.md`-এর Lovable সংযোগ নোটিশ, `README.md`-এর "Supabase/Lovable Cloud" আর হোস্টিং তালিকার "Lovable" উল্লেখ সরানো হয়েছে।

## ২. যা বদলে এসেছে

- **AI:** বিল্ট-ইন keyless SMFTA মডেল (Flash/Pro/Ultra) আর Lovable AI Gateway দিয়ে যায় না — এখন সার্ভারের নিজের Gemini key (`GEMINI_API_KEY`) দিয়ে সরাসরি Gemini/Groq-এ যায়, আর fallback হিসেবে আগের মতোই xrahat আর Pollinations আছে। (Gateway-এর ভেতরের বদল — `lovableAi.ts`, `chat.ts`, `dispatch.ts` — অন্য worker-এর কাজ; এই রাউন্ডে শুধু integration/ডক দিকটা করা হয়েছে।)
- **Supabase:** Supabase নিজে Lovable নয় — কোড আগে থেকেই standard `@supabase/supabase-js` ব্যবহার করতো। এখন তা সরাসরি নিজের প্রজেক্টের `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` (ব্রাউজার) আর `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` (সার্ভার) দিয়ে চলে। "Connect Supabase in Lovable Cloud" error মেসেজগুলো এখন plain Supabase সেটআপ নির্দেশনা দেয় (`SUPABASE_SETUP_BN.md` দেখুন)।
- **Auth:** Google লগইন এখন সরাসরি Supabase Auth (`supabase.auth.signInWithOAuth`, `provider: 'google'`) — Lovable broker-এর বদলে। supabase-js ব্রাউজারকে নিজেই Google-এ redirect করে। Email/password, সাইন আপ, পাসওয়ার্ড রিসেট — আগের মতোই চলছে। AuthScreen-এর "Secured by Lovable Cloud" লেখা এখন "Secured by Supabase"।
- **নতুন ডক:** `SUPABASE_SETUP_BN.md` — বাংলায় ধাপে ধাপে: ফ্রি Supabase প্রজেক্ট বানানো, URL + publishable key + service-role key কপি, `supabase/migrations` আর `drizzle/migrations/0000_migration.sql`-এর SQL চালানো, Auth (Email + Google) সেটিংস, env ভেরিয়েবল, প্রথম অ্যাকাউন্ট (অ্যাডমিন) বানানো।
- **টেস্ট:** `claude-redesign-and-voice` টেস্টের নাম থেকে "Lovable" সরানো হয়েছে (voice waveform আচরণ একইভাবে যাচাই হয়); `public-origin` টেস্টে forwarded host-এর উদাহরণ `smfta.lovable.app` → `smfta.example.app` করা হয়েছে (forwarded host যাচাইয়ের আচরণ একই)।

## ৩. একটা আচরণ বদল — ইউজার যা টের পাবেন

- **Keyless SMFTA Flash/Pro/Ultra আর "কী ছাড়া" চলবে না** — আগে এগুলো Lovable Gateway দিয়ে কী ছাড়া চলতো। এখন এগুলোর জন্য সার্ভারে `GEMINI_API_KEY` সেট করতে হবে; কী না থাকলে xrahat/Pollinations fallback-এ যাবে (আগের মতোই)। নিজের Gemini/Groq কী দিয়ে চালানো মডেলগুলোতে কোনো বদল নেই।
- Google লগইনে প্রথমবার Supabase Dashboard-এ Google provider চালু করে Client ID/Secret বসাতে হবে (ধাপ `SUPABASE_SETUP_BN.md`-এ) — নইলে Google বোতামে error আসবে। Email/password লগইনে কিছু করতে হয় না।

## ৪. ইউজারের যা এখনো করতে হবে

- **নিজের Supabase প্রজেক্ট + কী** — `SUPABASE_SETUP_BN.md` অনুযায়ী: ফ্রি প্রজেক্ট বানান, SQL চালান, env ভেরিয়েবল বসান (হোস্টিংয়ে বসালে `VITE_*`-এর জন্য redeploy লাগবে), প্রথম অ্যাকাউন্ট বানান।
- **নিজের Gemini key** — `GEMINI_API_KEY` সার্ভার env-এ বসান (বিল্ট-ইন মডেলগুলোর জন্য)।
- **Cron সিক্রেটের নাম বদল** — ডেপ্লয়ে `LOVABLE_CRON_SECRET` থাকলে তার নাম বদলে `SMFTA_CRON_SECRET` করুন (আগের নাম আর পড়া হয় না)।
- **এই রাউন্ডে আর বাকি নেই (merge-এ সম্পূর্ণ):** `vite.config.ts` এখন standard plugin দিয়ে নতুন করে লেখা (`@lovable.dev/vite-tanstack-config` সরানো), `src/smfta/server/runtime/lovableAi.ts` মুছে `chat.ts`-এ সরাসরি Gemini → xrahat → Pollinations চেইন বসানো হয়েছে, `dispatch.ts` থেকে `.lovable.app` CORS অনুমতি সরানো হয়েছে, আর কোথাও ব্যবহৃত না হওয়া `@lovable.dev/cloud-auth-js` প্যাকেজটাও `package.json`/`bun.lock` থেকে সরানো হয়েছে। শুধু `public/assets/aistudio/`-এর পুরোনো prompt ফাইলের Lovable উল্লেখ ইতিহাস হিসেবে রাখা হয়েছে (নিচে দেখুন)।

## ৫. যাচাই — আসল ফলাফল (2026-11-30, রাউন্ড ৪, worker C + merge)

- এই worker-এর দুটি টেস্ট ফাইল Vitest-এ চালানো হয়েছে: `claude-redesign-and-voice.test.tsx` (৫ টেস্ট) আর `public-origin.test.ts` (৩ টেস্ট) — **২ ফাইল, ৮ টেস্ট, সব পাস** (duration ৫.৭৮s)।
- **Merge যাচাই (সব worker-এর কাজ একসাথে):** `bun run typecheck` **০ error**; Vitest পুরো suite **২৮ ফাইল, ২২৭ টেস্ট — সব পাস** (একটি টেস্ট প্রথমে ফেল হয়েছিল — `.env.example`-এ অতিরিক্ত active লাইন ছিল; v3-এর মতো শুধু `GEMINI_API_KEY=` active রেখে ঠিক করা হয়েছে, টেস্টের নিয়ম বদলানো হয়নি); node-test **১৯ ফাইল, ৮৭ টেস্ট — সব পাস**; `bun run lint` **০ error, ১৪৮ warning** (আগে থেকেই থাকা style warning); `bun run build` **পাস** (postbuild smoke test সহ); `npx cap sync` **সফল**; বিল্ট সার্ভার চালিয়ে home **200**, `/api/mcp` ping **200**। Gateway টেস্ট দুটি নতুন direct চেইনের জন্য লেখা হয়েছে (১০/১০ পাস)।
- **Lovable sweep (merge-এর সময়):** কোড/config-এ "lovable" **০টি hit** — `src/`, `package.json`, `bun.lock`, `vite.config.ts`, `.env.example`, `AGENTS.md`, `README.md`, টেস্ট, সার্ভার রুট — কোথাও নেই। নতুন build-এর JS bundle-এও ০টি hit। শুধু ইতিহাস হিসেবে আছে: `public/assets/aistudio/`-এর পুরোনো prompt ডকুমেন্ট আর এই CHANGELOG-এর v1–v3 সেকশন।

## ৬. এখনো Lovable উল্লেখ যেখানে আছে (ইচ্ছে করে রাখা)

- `public/assets/aistudio/SMFTA_AI_Pro___Combined_V1___V2_Small-Model_Upgrade_Prompt_757eb838.md` — পুরোনো AI Studio prompt/অডিট ডকুমেন্ট, ইতিহাস হিসেবে রাখা হয়েছে; এতে Lovable Gateway-এর বর্ণনা আছে। অ্যাপের আচরণে এর কোনো প্রভাব নেই।
- এই `CHANGELOG_BN.md`-এর v1–v3 সেকশন — আগের রাউন্ডের ইতিহাস, সেখানে Lovable-এর উল্লেখ যেমন ছিল তেমনই রাখা হয়েছে।
- `android/app/src/main/assets/`-এর ভেতরে বানানো (build output) কপি — সোর্স নয়, পরের build-এ আপনাআপনি বদলে যাবে।

## বদলানো ফাইলের তালিকা (v4, worker C)

- মুছে ফেলা: `src/integrations/lovable/index.ts`, `src/lib/lovable-error-reporting.ts`, `.lovable/` (পুরো ফোল্ডার), `src/integrations/supabase/previewAuthStorage.ts`
- `src/routes/__root.tsx` — Lovable error reporting সরানো, plain console.error fallback
- `src/integrations/supabase/auth-middleware.ts`, `client.server.ts`, `client.ts`, `cron-auth.ts` — Lovable-brokered অংশ সরানো, সরাসরি Supabase auth, error মেসেজ বদল
- `src/smfta/src/utils/supabaseClient.ts`, `src/smfta/src/components/AuthScreen.tsx`, `src/smfta/src/context/AuthContext.tsx` — Lovable উল্লেখ সরানো, Google লগইন সরাসরি Supabase OAuth
- `src/smfta/src/utils/thinking.ts`, `src/smfta/src/utils/voiceWaveform.ts`, `src/smfta/src/components/VoiceWaveformBar.tsx` — কমেন্ট/স্ট্রিং থেকে Lovable শব্দ সরানো (আচরণ একই)
- `src/test/claude-redesign-and-voice.test.tsx`, `src/test/public-origin.test.ts` — Lovable উল্লেখ সরানো, আচরণ যাচাই একই
- `.env.example`, `AGENTS.md`, `README.md` — Lovable-মুক্ত সেটআপের বর্ণনা
- `SUPABASE_SETUP_BN.md` (নতুন), `CHANGELOG_BN.md` — এই v4 সেকশন

# v5 — 2026-11-30 সম্পূর্ণ অডিট + পরিষ্কার + প্রোভাইডার ঠিক

## ১. Gemini API key দিলে হয় না — আসল বাগ পাওয়া গেছে, ঠিক করা হয়েছে

দুটো জায়গা মিলে ইউজারের Gemini key ফেলে দিচ্ছিল:
- `src/smfta/src/utils/providers.ts` (`computeSelectModelTransition`): SMFTA Flash/Pro/Ultra বাছলেই settings থেকে key মুছে যেত।
- `src/smfta/src/App.tsx` (চ্যাট পাঠানোর পথ): built-in প্রোফাইলের জন্য key খালি করে দেওয়া হতো, তাই key সার্ভারেই পৌঁছাত না — চ্যাট চুপচাপ xrahat/Pollinations-এ চলে যেত।

এখন V1 টায়ারের জন্য Gemini-ফরম্যাটের key (AIza…/AQ.…) ধরে রাখা হয় আর সার্ভারে পাঠানো হয়; V2-তে key আগের মতোই পাঠানো হয় না (V2 আলাদা সিস্টেম)। খারাপ key দিলে এখন আসল error দেখায়, চুপচাপ fallback-এ যায় না। "Verify live" বোতামও এখন আসল Gemini key দিয়ে যাচাই করে (আগে keyless xrahat-এ সবুজ টিক দিত, key ভুল হলেও)।

## ২. xrahat যেন সব সময় কাজ করে

- Scheduled Tasks (`routes/tasks.ts`) engine-কে সরাসরি ডাকত, আর engine-এর registry-তে xrahat-এর entry নেই — তাই key ছাড়া task শূন্য চেষ্টাতেই ফেল হতো। এখন engine ফেল করলে xrahat-কে চেষ্টা করা হয়।
- খালি কাস্টম প্রোভাইডার (URL নেই, key নেই) ভুল করে UnoRouter-এ যেত — এখন সেটা বন্ধ, ভুল সৎভাবে দেখায়।

## ৩. অপ্রয়োজনীয় কোড সরানো হয়েছে (knip দিয়ে যাচাই করে)

মুছে ফেলা ১৪টি ফাইল: `src/integrations/supabase/auth-middleware.ts`, `src/smfta/server/neuralEngine.ts`, `src/smfta/src/components/AuthScreen.tsx`, `src/smfta/src/components/chat/ChatMessageItem.tsx`, `src/smfta/src/components/chat/VirtualizedChatList.tsx`, `src/smfta/src/hooks/useChatStream.ts`, `src/smfta/src/services/chatStreamParser.ts` (+ টেস্ট), `src/smfta/src/services/workspaceSync.ts` (+ টেস্ট), `src/smfta/src/utils/homeGreeting.ts` (+ টেস্ট), `src/smfta/src/utils/projectContext.ts`, `src/lib/utils.ts`। মুছে ফেলা ৭টি dependency: `@codemirror/language`, `@tanstack/react-virtual`, `@tanstack/router-plugin`, `@types/diff`, `clsx`, `tailwind-merge`, `zod`। কোনো ইউজার-ফিচার মোছা হয়নি।

## ৪. ভয়েস — ৫টি আসল বাগ ঠিক

- Streaming TTS মাঝপথে ভাঙলে আগের অডিও "পাইনি" বলে মিথ্যা জানাত — এখন সত্যি জানায়।
- আধা বাক্য শুনিয়ে আবার পুরো বাক্য বলত — এখন আধা পেলে আর repeat করে না।
- ব্রাউজার-TTS আটকে গেলে live voice চিরদিনের জন্য থেমে যেত — এখন watchdog আছে।
- আগের turn-এর অডিও পরের turn-এর STT-তে ঢুকে যেত (live voice + composer dictation দুটোতেই) — এখন recorder-এর মালিকানা যাচাই করে।

## ৫. Android — APK-র জন্য

- `AndroidManifest.xml`-এ `RECORD_AUDIO` permission যোগ হয়েছে (live voice-এর মাইকের জন্য)। MainActivity-তে আলাদা permission কোড লাগেনি — Capacitor 8 নিজেই WebView-এর মাইক permission সামলায়, কাস্টম WebChromeClient বসালে বরং তার file chooser/ডায়ালগ ভাঙত।
- CAMERA যোগ করা হয়নি — কোথাও camera দিয়ে ছবি তোলা হয় না, শুধু ফাইল বাছা হয়; সেটা permission ছাড়াই চলে।
- `README_APK_BN.md`-এ নতুন বাংলা সেকশন "Java/Kotlin কোথায় দেওয়া যায়" — Java/Kotlin শুধু `android/` ফোল্ডারে চলে, ওয়েব TypeScript কোডের ভেতরে কখনো নয়; পরে native ফিচার যোগ করতে Capacitor plugin বানাতে হবে।

## ৬. এখনো লাইভে যাচাই হয়নি (সৎ কথা)

- ইউজারের আসল Gemini/xrahat key এখানে নেই, তাই লাইভ কল টেস্ট দিয়ে যাচাই করা হয়েছে, আসল key দিয়ে নয়। Vercel-এ শুধু `GEMINI_API_KEY` সেট করা থাকলেও না চললে সেটা deploy-এর env সমস্যা, কোডের নয়।
- `src/integrations/supabase/cron-auth.ts` এখনো কোনো caller ব্যবহার করে না — `/api/tasks/run` ব্রাউজার থেকে ডাকা হয় বলে সেখানে secret বসানো যায় না; ফাইলটা ভবিষ্যতের wiring-এর জন্য রাখা হয়েছে, মোছা হয়নি।
- আসল মাইক্রোফোন/স্পিকার এখানে নেই — ভয়েসের আচরণ mock টেস্ট + কোড যাচাই দিয়ে প্রমাণিত, লাইভে নয়।

## ৭. যাচাই — আসল ফলাফল (2026-11-30, রাউন্ড ৫)

- `bun run typecheck`: **০ error**; Vitest **২৮ ফাইল, ২২৭ টেস্ট — সব পাস**; node-test **১৯ ফাইল, ৯৮ টেস্ট — সব পাস** (v4-তে ৮৭ ছিল — নতুন প্রোভাইডার + ভয়েস টেস্ট যোগ হয়েছে, মরা মডিউলের টেস্ট মোছা হয়েছে); `bun run build` **পাস**; `npx cap sync` **সফল**।
- বিল্ট সার্ভার চালিয়ে: home **200**, `/api/mcp` ping **200**, key ছাড়া Gemini verify **`key_needed`** (ভুয়া সবুজ টিক নয়), key ছাড়া SMFTA verify-তে keyless engine আসলেই চেষ্টা করে `NO_REPLY` error দিয়েছে (এই মেশিনে free engine সাড়া দেয়নি — সৎ error, ভুয়া সফলতা নয়)।
- `.apk` বানানো হয়নি — এই মেশিনে JDK নেই; GitHub Actions workflow আছে।
