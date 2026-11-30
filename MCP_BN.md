# MCP — SMFTA AI Pro (Bangla)

SMFTA দুই দিকেই MCP (Model Context Protocol) কথা বলে:

1. **SMFTA → বাইরের MCP সার্ভার** (client): Settings → Connections → MCP সার্ভার থেকে অন্য সার্ভারের টুল যুক্ত করা যায়।
2. **বাইরের MCP ক্লায়েন্ট → SMFTA** (server): `POST /api/mcp` — Claude Desktop বা যেকোনো MCP ক্লায়েন্ট SMFTA-র টুল ডাকতে পারে।

দুটোই আসল JSON-RPC 2.0, HTTP/SSE-তে। কোনো ডেমো/ভান নেই।

---

## ১. SMFTA-কে Claude Desktop / অন্য MCP ক্লায়েন্টে যুক্ত করা

ডেপ্লয় করা সাইটের `/api/mcp` এন্ডপয়েন্ট ব্যবহার করুন। উদাহরণ (Claude Desktop `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "smfta": {
      "url": "https://codebase-revival-seven.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer <AI_ADMIN_TOKEN>"
      }
    }
  }
}
```

অন্য MCP ক্লায়েন্টে (যেমন MCP Inspector, Cursor, VS Code) একই URL + `Authorization: Bearer <টোকেন>` হেডার দিন। টোকেন ছাড়া কানেক্ট করলে সার্ভার `initialize` → `tools/list` → `tools/call` — এই তিন ধাপে সাড়া দেয়।

### টুলগুলো

| টুল | কাজ | আর্গুমেন্ট |
|---|---|---|
| `smfta_chat` | SMFTA-র সাথে চ্যাট (non-streaming উত্তর) | `prompt` (আবশ্যক), `model`, `systemInstruction`, `maxTokens` |
| `smfta_web_search` | লাইভ ওয়েব সার্চ (DuckDuckGo + Wikipedia) | `query` (আবশ্যক) |
| `smfta_list_models` | ব্যবহারযোগ্য মডেলের তালিকা | — |

### নিরাপত্তা (AI_ADMIN_TOKEN)

- সার্ভারে `AI_ADMIN_TOKEN` সেট করা থাকলে `/api/mcp` কল করতে হলে `Authorization: Bearer <টোকেন>` বা `X-Admin-Token: <টোকেন>` হেডার **আবশ্যক**। ভুল/অনুপস্থিত টোকেনে `401` আসে।
- `AI_ADMIN_TOKEN` সেট করা না থাকলে এন্ডপয়েন্টটি খোলা থাকে — এটা ইচ্ছাকৃত (লোকাল ডেভ/পরীক্ষার জন্য), তবে **পাবলিক ডেপ্লয়ে অবশ্যই `AI_ADMIN_TOKEN` সেট করুন**। এই দিক থেকে `/api/mcp`, `/ai/health`-এর চেয়ে খোলা — সেখানে প্রোডাকশনে টোকেন ছাড়া `503` fail-closed হয়।
- গোপন কী/টোকেন কখনো লগ করা হয় না।

---

## ২. বাইরের MCP সার্ভার SMFTA-তে যুক্ত করা

**Settings → Connections → MCP সার্ভার** প্যানেলে:

1. সার্ভারের **নাম** ও **URL** দিন (যেমন `https://mcp.example.com/rpc`)।
2. **Transport**: `HTTP` বা `SSE` বাছুন।
3. **Auth**: None / Bearer token / Custom header।
4. **সার্ভার যোগ করুন** চাপুন, তারপর **Test** চাপুন — সার্ভার আসলেই `initialize` + `tools/list` দিয়ে সাড়া দিচ্ছে কি না, কত ms লাগলো, কয়টা টুল পাওয়া গেল — সব দেখাবে।

সার্ভার-সাইড এন্ডপয়েন্ট (সেটিংস ক্লায়েন্ট-সাইডে থাকে বলে সার্ভার-তালিকা request body-তে পাঠাতে হয়):

- `POST /api/mcp/test` — একটি সার্ভার পরীক্ষা (`{ urlOrCommand, transport, authType, authSecret, authHeaderName }`)
- `POST /api/mcp/servers` — `{ servers: [...] }` পাঠালে প্রতিটি সার্ভারের লাইভ probe স্ট্যাটাস ফেরত দেয়
- `POST /api/mcp/tools` — `{ servers: [...] }` পাঠালে সব সার্ভারের `tools/list` একসাথে ফেরত দেয় (GET নয় — সার্ভার-তালিকা query string-এ ধরে না)
- `POST /api/mcp/call` — একটি সার্ভারের টুল ডাকা (`{ url, toolName, arguments, ...auth }`)। পুরনো `/api/mcp/call-tool` (`urlOrCommand` + `toolName`) এখনো কাজ করে।

প্রতিটি সার্ভারের ব্যর্থতা response-এ আলাদা করে (`ok: false`, `error`, `errorCode` সহ) জানানো হয় — কখনো লুকানো হয় না।

### গোপন কী কীভাবে রাখা হয়

- MCP সার্ভারের টোকেন/সিক্রেট ব্রাউজারে **AES-256-GCM** দিয়ে সিল করে (`enc:v1:...`) `smfta_mcp_servers` কী-তে রাখা হয় (`src/smfta/src/utils/mcpClient.ts` + `secureKeystore.ts`)।
- `settings.mcpServers` ফিল্ডে শুধু সিক্রেট-ছাড়া মিরর (নাম/URL/transport/স্ট্যাটাস) থাকে — `sanitizeSettings` সবসময় `authSecret` মুছে `''` করে দেয়। তাই plain `smfta_settings` blob-এ কখনো প্লেইনটেক্সট সিক্রেট যায় না।

---

## ৩. সৎ সীমাবদ্ধতা (Honest limits)

- **stdio নয় — শুধু HTTP/SSE।** লোকাল কমান্ড (`npx ...`, `python ...`) দিয়ে MCP সার্ভার চালানো Vercel/edge রানটাইমে সম্ভব নয়; এমন টার্গেটে `EDGE_STDIO_UNSUPPORTED` (400) আসে। stdio সার্ভার ব্যবহার করতে চাইলে সেটিকে HTTP/SSE bridge দিয়ে প্রকাশ করতে হবে।
- **SSRF সুরক্ষা আছে।** প্রাইভেট/লোকাল নেটওয়ার্ক ঠিকানা (localhost ছাড়া) ব্লক করা হয় — `SSRF_BLOCKED` (400) আসে।
- **লাইভ যাচাই এখানে হয়নি।** আসল বাইরের MCP সার্ভার/আসল কী দিয়ে এই রাউন্ডে লাইভ সংযোগ পরীক্ষা করা হয়নি — এন্ডপয়েন্টগুলো Vitest-এ (initialize/tools/list/list_models, stdio প্রত্যাখ্যান, per-server error রিপোর্ট) যাচাই করা হয়েছে মাত্র। Claude Desktop দিয়ে হাতে পরীক্ষা এখনো বাকি।
- `smfta_chat` non-streaming — MCP-তে স্ট্রিমিং উত্তর আসে না।
- `smfta_web_search` DuckDuckGo JSON + Wikipedia ব্যবহার করে; ২.৫ সেকেন্ডের বাজেট — সময় শেষ হলে যা পাওয়া গেছে তাই ফেরত দেয়।
