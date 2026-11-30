# SMFTA AI PRO — নিজের Supabase প্রজেক্ট সেটআপ (হোস্টেড গেটওয়ে ছাড়া)

> v4 (2026-11-30) থেকে এই অ্যাপ সম্পূর্ণ স্বাধীন — কোনো হোস্টেড AI গেটওয়ে অ্যাকাউন্ট, হোস্টেড এডিটর বা ব্রোকারড ক্লাউড লাগে না। ডেটা আর লগইন চলে আপনার **নিজের ফ্রি Supabase প্রজেক্টে**, আর AI চলে আপনার নিজের Gemini/Groq কী-তে। এই গাইডে ধাপে ধাপে সব লেখা আছে — একবার করলেই হবে।

## যা যা লাগবে

- একটা Supabase অ্যাকাউন্ট — https://supabase.com (ফ্রি tier-ই যথেষ্ট)
- একটা Gemini API key — https://aistudio.google.com/apikey (ফ্রি)
- আপনার লাইভ সাইটের ঠিকানা (যেমন `https://smfta.vercel.app`) — ডেপ্লয়ের পর জানা যাবে, তখন ধাপ ৪-এর redirect URL-এ বসাতে হবে

---

## ধাপ ১ — ফ্রি Supabase প্রজেক্ট বানান

1. https://supabase.com-এ গিয়ে **Sign in / Start your project**-এ ক্লিক করুন (GitHub দিয়ে লগইন করা যায়)।
2. Dashboard-এ **New project**-এ ক্লিক করুন।
3. ফর্মটি পূরণ করুন:
   - **Name:** যেমন `smfta-ai-pro`
   - **Database Password:** একটা শক্ত পাসওয়ার্ড দিন — এটা কোথাও লিখে রাখুন, ডেটাবেসে সরাসরি ঢুকতে লাগবে।
   - **Region:** `Singapore (Southeast Asia)` বা আপনার কাছের region (সৌদি আরব থেকে Singapore সাধারণত ভালো)।
   - **Pricing Plan:** `Free` সিলেক্ট করুন।
4. **Create new project**-এ ক্লিক করুন — প্রজেক্ট তৈরি হতে ১–২ মিনিট লাগে।
5. প্রজেক্ট খুলে গেলে বাঁদিকের মেনু থেকে **Project Settings (⚙️) → Data API**-এ যান। এখানেই পরের ধাপের তিনটি জিনিস পাবেন।

---

## ধাপ ২ — তিনটি কী কপি করুন

**Project Settings → Data API** পেজ থেকে:

| জিনিস | কোথায় পাবেন | কোথায় বসবে |
|---|---|---|
| **Project URL** | `Project URL` — যেমন `https://abcd1234.supabase.co` | `SUPABASE_URL` ও `VITE_SUPABASE_URL` |
| **Publishable key** | `Project API keys → publishable` — `sb_publishable_...` দিয়ে শুরু | `SUPABASE_PUBLISHABLE_KEY` ও `VITE_SUPABASE_PUBLISHABLE_KEY` |
| **Service role key (secret)** | `Project API keys → secret` — `sb_secret_...` দিয়ে শুরু; **Reveal** চাপলে দেখাবে | শুধু `SUPABASE_SERVICE_ROLE_KEY` |

> ⚠️ **সতর্কতা:** Service role key (secret key) দিয়ে ডেটাবেসের সবকিছু করা যায়, RLS-ও বাইপাস হয়। এটা **কখনো** ব্রাউজারে যাবে না — `VITE_*` ভেরিয়েবলে বসাবেন না, Git-এ কমিট করবেন না, কাউকে শেয়ার করবেন না। শুধু সার্ভারের env-এ থাকবে। Publishable key ব্রাউজারে ব্যবহারের জন্য নিরাপদ — RLS প্রতিটি ইউজারকে শুধু তার নিজের ডেটাই দেখতে দেয়।

---

## ধাপ ৩ — ডেটাবেসে টেবিল বানান (SQL চালান)

Supabase Dashboard-এ বাঁদিকের মেনু থেকে **SQL Editor → New query**-এ যান। নিচের তিনটি SQL **আলাদা আলাদা করে** চালান (একটা চালিয়ে Run চাপুন, তারপর পরেরটা):

### ৩.১ মূল টেবিল — `drizzle/migrations/0000_migration.sql`

এই ফাইলের পুরো SQL কপি করে SQL Editor-এ পেস্ট করে **Run** চাপুন। এতে বানানো হয়:

- `smfta_profiles` — ইউজার প্রোফাইল (নতুন ইউজার সাইন আপ করলেই trigger দিয়ে আপনাআপনি তৈরি হয়)
- `smfta_user_state` — সেটিংস, মেমরি, নোট, উইজেট, স্কিল
- `smfta_chat_sessions` — চ্যাট হিস্ট্রি
- প্রতিটি টেবিলে **Row Level Security (RLS)** চালু হয় — প্রত্যেক ইউজার শুধু নিজের row দেখতে/বদলাতে পারে।

### ৩.২ V2 টেবিল — `supabase/migrations/20261115_v2_usage_quota.sql` ও `20261116_v2_rag_and_memory.sql`

দুটি ফাইলের SQL-ও একইভাবে SQL Editor-এ চালান। এতে বানানো হয়:

- `smfta_v2_usage`, `smfta_v2_quota_config` — V2 মডেলের ব্যবহার আর কোটা
- `smfta_v2_document_chunks`, `smfta_v2_memories` — V2 RAG আর মেমরি

### ৩.৩ শেয়ার্ড প্রিভিউ টেবিল — `smfta_published_previews`

এই টেবিলের জন্য রিপোতে আলাদা migration ফাইল নেই, তাই নিচের SQL-টি সরাসরি চালান। এটা শেয়ার্ড ওয়েবসাইট প্রিভিউ (`/preview/:id`) সেভ করে। শুধু সার্ভারের service-role key এটা ব্যবহার করে, তাই ইউজারদের জন্য আলাদা policy লাগে না:

```sql
create table if not exists public.smfta_published_previews (
  id text primary key,
  title text,
  html text not null,
  files jsonb not null default '[]'::jsonb,
  owner_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.smfta_published_previews enable row level security;
```

> ✅ যাচাই: SQL Editor-এ `select table_name from information_schema.tables where table_name like 'smfta%';` চালালে উপরের সব টেবিল দেখা যাবে।

---

## ধাপ ৪ — Auth সেটিংস (Email + Google লগইন)

1. Dashboard-এ **Authentication → Sign In / Providers**-এ যান।
2. **Email** provider **Enabled** আছে কি না দেখুন (ডিফল্টে চালু থাকে)। **Confirm email** চালু রাখাই ভালো — নতুন ইউজারকে ইমেইলে লিংক চাপতে হবে।
3. **Google** লগইন চাইলে:
   - **Google** provider-এ ক্লিক করে **Enabled** করুন।
   - Google Cloud Console (https://console.cloud.google.com/apis/credentials) থেকে OAuth Client-এর **Client ID** ও **Client Secret** বানিয়ে এখানে বসান। এগুলোই `.env`-এর `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`।
   - Google Cloud Console-এর **Authorized redirect URI**-তে এটা যোগ করুন:
     `https://<আপনার-supabase-project-ref>.supabase.co/auth/v1/callback`
     (project-ref হলো Project URL-এর `https://` আর `.supabase.co`-এর মাঝের অংশ।)
4. **Authentication → URL Configuration**-এ যান:
   - **Site URL:** আপনার লাইভ সাইটের ঠিকানা বসান, যেমন `https://smfta.vercel.app` (লোকালে টেস্ট করলে `http://localhost:3000`)।
   - **Redirect URLs → Add URL:** একই ঠিকানা আর প্রয়োজনে `https://<আপনার-ডোমেইন>/auth/callback` যোগ করুন। ইমেইল কনফার্মেশন আর পাসওয়ার্ড রিসেটের লিংক এখানেই ফেরে।

> লোকালে (`bun run dev`) চালালে Site URL `http://localhost:3000` রাখুন; লাইভ ডোমেইন পেলে এখানে এসে বদলে নিন।

---

## ধাপ ৫ — Env ভেরিয়েবল সেট করুন

রিপোর `.env.example` দেখে `.env` ফাইল বানান (লোকালে) আর হোস্টিং ড্যাশবোর্ডে (Vercel/Cloud Run) একই মানগুলো বসান:

```sh
# AI — বিল্ট-ইন SMFTA মডেল (Flash/Pro/Ultra) + Gemini চ্যাট/ভয়েসের জন্য
GEMINI_API_KEY=<আপনার-gemini-key>

# নিজের Supabase — সার্ভার
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_SERVICE_ROLE_KEY=sb_secret_...

# নিজের Supabase — ব্রাউজার (build-time, বান্ডেলে যায়)
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...

# Google OAuth (ধাপ ৪.৩-এর Client ID/Secret)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# প্রোডাকশনে /api/ai/health ও /api/ai/kill-switch-এর জন্য
AI_ADMIN_TOKEN=<নিজে-বানানো-শক্ত-টোকেন>

# (ঐচ্ছিক) scheduled-task wake-up ping-এর সিক্রেট
# SMFTA_CRON_SECRET=<নিজে-বানানো-শক্ত-সিক্রেট>
```

> ⚠️ `VITE_*` ভেরিয়েবল **build-time** — হোস্টিং প্যানেলে যোগ/বদলের পর অবশ্যই **নতুন করে build + redeploy** করতে হবে, নইলে ব্রাউজার পুরোনো মানই ব্যবহার করবে।

---

## ধাপ ৬ — প্রথম অ্যাকাউন্ট (অ্যাডমিন) বানান

এই অ্যাপে আলাদা কোনো "admin সাইন-আপ পেজ" নেই — প্রথম ইউজারই অ্যাডমিনের কাজ করে:

1. অ্যাপ খুলে **Create an account**-এ ক্লিক করুন, নিজের ইমেইল + পাসওয়ার্ড + নাম দিয়ে সাইন আপ করুন।
2. ইমেইলে আসা কনফার্মেশন লিংকে ক্লিক করুন (Email provider-এ Confirm email চালু থাকলে)।
3. সাইন ইন করুন। ডেটাবেসের trigger আপনাআপনি `smfta_profiles` আর `smfta_user_state`-এ আপনার row বানিয়ে দেবে।
4. (ঐচ্ছিক) **V2 অ্যাডমিন** চাইলে env-এ নিজের ইমেইল বসান:
   `V2_ADMIN_EMAILS=আপনার-ইমেইল@example.com` — এতে V2-এর অ্যাডমিন সুবিধা শুধু এই ইমেইলে চালু হয়।
5. যাচাই: Supabase Dashboard-এ **Table Editor → smfta_profiles** খুলে দেখুন — আপনার ইমেইলসহ একটা row আছে কি না।

> প্রথম অ্যাকাউন্টের ইমেইল-পাসওয়ার্ড যত্নে রাখুন — এটাই আপনার মূল অ্যাকাউন্ট। পাসওয়ার্ড ভুলে গেলে অ্যাপের লগইন পেজের **Forgot password** দিয়ে রিসেট করা যায় (ধাপ ৪-এর redirect URL ঠিক থাকলে)।

---

## ধাপ ৭ — ঠিকমতো চলছে কি না যাচাই করুন

1. লোকালে `bun install` তারপর `bun run dev` চালিয়ে অ্যাপ খুলুন।
2. নতুন অ্যাকাউন্টে সাইন ইন করুন → একটা চ্যাট করুন → পেজ রিলোড দিন → চ্যাট হিস্ট্রি ফিরে আসলে Supabase sync চলছে।
3. অ্যাপের **Settings → Connections → সংযোগ পরীক্ষা**-এ গিয়ে **"লাইভ সংযোগ পরীক্ষা চালান"** চাপুন — Supabase `✓ সংযুক্ত` দেখালে ঠিক আছে।
4. Supabase Dashboard-এ **Table Editor → smfta_chat_sessions**-এ আপনার চ্যাটের row দেখা যাবে।

---

## সমস্যা হলে

| সমস্যা | কারণ / সমাধান |
|---|---|
| `Missing Supabase environment variable(s)` | `.env`-এ `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` (সার্ভার) বা `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` (ব্রাউজার) বসানো হয়নি। হোস্টিংয়ে বসালে redeploy করুন। |
| সাইন আপ হয় কিন্তু প্রোফাইল তৈরি হয় না | ধাপ ৩.১-এর SQL পুরো চালানো হয়নি (trigger `on_auth_user_created_smfta` নেই)। আবার চালান। |
| Google লগইনে `redirect_uri_mismatch` | ধাপ ৪.৩-এর redirect URI Google Cloud Console-এ ভুল/বাদ পড়েছে — Supabase-এর `https://<project-ref>.supabase.co/auth/v1/callback` হুবহু বসান। |
| ইমেইল কনফার্মেশন লিংক ভুল সাইটে যায় | ধাপ ৪.৪-এর **Site URL** লাইভ ডোমেইন দিয়ে আপডেট করুন। |
| চ্যাট হিস্ট্রি রিলোডে হারিয়ে যায় | `smfta_chat_sessions` টেবিল নেই বা RLS policy নেই — ধাপ ৩.১ আবার চালান। |
| `service_role key` সংক্রান্ত error | Service-role key শুধু সার্ভারে (`SUPABASE_SERVICE_ROLE_KEY`) — ভুল করে `VITE_*`-এ বসিয়ে থাকলে সরিয়ে ফেলুন আর Supabase-এ key রোটেট করুন। |

---

## Supabase CLI ব্যবহার করলে (ঐচ্ছিক)

রিপোর `supabase/config.toml`-এ এখনো পুরোনো প্রজেক্টের `project_id` লেখা আছে। CLI দিয়ে নতুন প্রজেক্টে লিংক করতে:

```sh
supabase link --project-ref <নতুন-project-ref>
```

এরপর `supabase/migrations/`-এর SQL ফাইলগুলো `supabase db push` দিয়ে চালানো যায় — তবে ধাপ ৩-এর SQL Editor পদ্ধতিই সহজ আর যথেষ্ট।
