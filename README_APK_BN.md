# SMFTA AI Pro — Android APK (Capacitor WebView wrapper) — Bangla

## সৎ কথা আগে (Honest architecture)

এই APK **নেটিভ রিওয়াইট নয়**। এটি একটি Capacitor WebView wrapper:

- ফোনে কোনো সার্ভার চলে না — SMFTA TanStack Start + Nitro সার্ভার অ্যাপ।
- APK-র WebView লাইভ সাইট খোলে: **https://codebase-revival-seven.vercel.app**
- API সার্ভার Vercel-এই থাকে।
- তাই **APK চালাতে ইন্টারনেট আবশ্যক** — অফলাইনে অ্যাপ খুলবে না (শুধু পুরনো কপি করা ওয়েব ফাইল থাকলে এরর পেজ দেখাতে পারে)।
- লাইভ সাইটে যা বদলায়, APK-তেও তাই দেখাবে — APK নতুন করে বিল্ড না করলেও সাইট আপডেট পাওয়া যায়।

`capacitor.config.ts`-এ এটাই লেখা আছে (`server.url` + `allowNavigation`)।

## যা আছে

- `capacitor.config.ts` — appId `com.smfta.aipro`, appName `SMFTA AI Pro`, `webDir: .output/public`, live URL।
- `android/` — আসল Android প্রজেক্ট (`AndroidManifest.xml`, `MainActivity.java`, `build.gradle`)। `INTERNET` ও `RECORD_AUDIO` (লাইভ ভয়েস মাইক) permission দেওয়া আছে।
- `package.json` — `cap:sync` (`npx cap sync`) ও `cap:open` (`npx cap open android`) স্ক্রিপ্ট।
- Capacitor 8.6.3 (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`) — `bun add` দিয়ে বসানো।

## GitHub Actions দিয়ে APK বানানো (সবচেয়ে সহজ — এই মেশিনে SDK নেই)

এই মেশিনে **JDK / Android SDK নেই**, তাই এখানে `./gradlew assembleDebug` চালানো যায়নি। APK বানানো হয় GitHub Actions-এ — `.github/workflows/build-apk.yml` দেখুন।

**main ব্রাঞ্চে push করলেই APK তৈরি হয়:**

1. কোড GitHub-এ push করুন (`main` ব্রাঞ্চ)।
2. GitHub repo-তে যান → উপরের **Actions** ট্যাব → বামে **"Build Debug APK"** → সবচেয়ে উপরের (সবুজ ✓) run-টি খুলুন।
3. নিচে **Artifacts** অংশে **smfta-ai-pro-debug-apk** দেখবেন → ক্লিক করে ZIP ডাউনলোড করুন।
4. ZIP খুললে ভেতরে `app-debug.apk` পাবেন।
5. APK ফোনে কপি করে ইনস্টল করুন (Unknown sources / Install unknown apps অনুমতি দিতে হতে পারে)।

**হাতে চালাতে চাইলে:** Actions → "Build Debug APK" → ডানদিকে **Run workflow** বোতাম → **Run workflow**।

**মনে রাখবেন:**
- Artifact ৩০ দিন থাকে (তারপর মুছে যায়) — দরকার হলে আবার push/run করুন।
- শুধু **ওয়েব সাইট** বদলালে নতুন APK লাগে না — WebView লাইভ সাইটই দেখায়।
- `android/` বা `capacitor.config.ts` বদলালে নতুন APK বানাতে push করুন।
- Workflow-তে যা যা আছে: checkout → Bun setup → `bun install` → `bun run build` → `npx cap sync` → JDK 17 + Android SDK (API 36) → `./gradlew assembleDebug` → artifact upload।

## Android Studio দিয়ে Debug APK বানানো

প্রয়োজন: Android Studio (Android SDK সহ), JDK 17।

1. এই repo ক্লোন/আনজিপ করুন।
2. `bun install` চালান (প্রথমবার)।
3. ওয়েব বিল্ড করুন: `bun run build`
4. Capacitor sync করুন: `bun run cap:sync` (অথবা `npx cap sync`)
5. Android Studio-তে `android/` ফোল্ডারটি খুলুন (Open → এই repo-র `android` ডিরেক্টরি)।
6. Gradle sync শেষ হলে টার্মিনালে (Android Studio-র Terminal, `android/` ডিরেক্টরিতে):
   - Windows: `gradlew.bat assembleDebug`
   - macOS/Linux: `./gradlew assembleDebug`
7. APK পাবেন: `android/app/build/outputs/apk/debug/app-debug.apk`

**Debug APK সরাসরি ফোনে ইনস্টল করা যায়** — সাইনিং লাগে না। ফোনে APK কপি করে ইনস্টল করুন (Unknown sources / Install unknown apps অনুমতি দিতে হতে পারে)।

## Release APK (Play Store / শেয়ার করার জন্য)

- Release APK-তে **সাইনিং আবশ্যক**। Android Studio → Build → Generate Signed App Bundle / APK → নিজের keystore (`.jks`) দিয়ে সাইন করুন। Keystore হারালে একই অ্যাপ আপডেট করা যাবে না — নিরাপদে রাখুন।
- Debug keystore দিয়ে সাইন করা APK Play Store নেয় না।

## প্রতিবার আপডেটের নিয়ম

- শুধু **ওয়েব সাইট** বদলালে APK নতুন করে বানাতে হয় না — WebView লাইভ সাইটই দেখায়।
- `capacitor.config.ts` বা নেটিভ কোড (`android/`) বদলালে: `bun run build` → `bun run cap:sync` → আবার `assembleDebug`।
- নতুন Capacitor প্লাগইন যোগ করলে `npx cap sync` চালাতেই হবে।

## Java/Kotlin কোথায় দেওয়া যায়

**সোজা কথা:** এই অ্যাপের আসল কোড TypeScript + React — সেটা ব্রাউজার/WebView-এর ভেতরে চলে। **Java/Kotlin কখনোই ওই ওয়েব কোডের ভেতরে লেখা যায় না** — `.tsx`/`.ts` ফাইলে `MainActivity` বা Android API ডাকলে সেটা চলবে না, বিল্ডও ভাঙবে। Java/Kotlin শুধু এক জায়গায় চলে: **`android/` ফোল্ডারের নেটিভ Android কোডে**।

**এখন যা আছে:**
- `android/app/src/main/java/com/smfta/aipro/MainActivity.java` — অ্যাপের একমাত্র Activity; Capacitor-এর `BridgeActivity`-কে extend করে। WebView, মাইক পারমিশন, ফাইল পিকার — সব Capacitor-ই সামলায়, তাই এখানে বাড়তি কোড নেই।
- `android/app/src/main/AndroidManifest.xml` — permission (`INTERNET`, `RECORD_AUDIO`) আর Activity ঘোষণা।
- `android/app/build.gradle` — appId `com.smfta.aipro`, version, SDK — বদলাবেন না, না বুঝে।

**পরে নতুন নেটিভ ফিচার লাগলে (যেমন: নেটিভ শেয়ার, ব্যাকগ্রাউন্ড নোটিফিকেশন, ফিঙ্গারপ্রিন্ট লক) কী করতে হবে:**
1. Capacitor প্লাগইন হিসেবে বানাতে হবে — নিজের `MainActivity`-তে হাত দেওয়া নয়। প্লাগইনের Java/Kotlin ফাইল যায় `android/app/src/main/java/com/smfta/aipro/`-এর নিচে (নতুন প্যাকেজ/ফোল্ডার), আর TypeScript থেকে ডাকার ব্রিজ থাকে `src/smfta/src/`-এর ওয়েব কোডে।
2. আগে দেখুন Capacitor-এর অফিসিয়াল প্লাগইনেই কাজটা হয় কি না (যেমন Push Notifications, Camera, Filesystem) — থাকলে সেটাই ব্যবহার করুন, নিজে লিখবেন না।
3. নতুন প্লাগইন যোগ করলে `npx cap sync` চালাতেই হবে, তারপর নতুন APK বানাতে হবে — শুধু ওয়েব সাইট আপডেটে এটা হয় না।

**যা নেই (ভুয়া দাবি নয়):** এখন কোনো কাস্টম নেটিভ ফিচার যোগ করা হয়নি — মাইক, ক্যামেরা পিকার, ফাইল আপলোড সবই WebView + Capacitor-এর বিল্ট-ইন ব্যবস্থায় চলে।

## সমস্যা হলে

- **APK খুলে সাদা পাতা / লোড হয় না:** ফোনে ইন্টারনেট আছে কি না দেখুন; `https://codebase-revival-seven.vercel.app` ব্রাউজারে খোলে কি না দেখুন — সাইট ডাউন থাকলে APK-ও চলবে না।
- **Gradle sync ব্যর্থ:** Android Studio-তে SDK Manager থেকে Android SDK + Platform-Tools আপডেট করুন; JDK 17 ব্যবহার করুন।
- **এই মেশিনে (এই রাউন্ডে) APK বিল্ড করা হয়নি** — এখানে JDK নেই (`java: command not found`), `ANDROID_HOME`/`ANDROID_SDK_ROOT` খালি, `~/Android`, `/opt/android*`, `/usr/lib/android-sdk` কিছুই নেই, `sdkmanager` নেই। তাই `./gradlew assembleDebug` চালানো হয়নি এবং কোনো `.apk` ফাইল তৈরি হয়নি। বদলে `.github/workflows/build-apk.yml` যোগ করা হয়েছে — GitHub Actions-এ push করলেই APK তৈরি হবে (উপরে "GitHub Actions দিয়ে APK বানানো" দেখুন)।
