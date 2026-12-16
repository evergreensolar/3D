# Evergreen Survey: the Android app

**বাংলায়:** এটা সাইট ইঞ্জিনিয়ারদের জন্য ছোট একটা Android অ্যাপ (APK)। ভিতরে পোর্টালের সার্ভে অ্যাপটাই খোলে
(`/survey-app`), তাই পোর্টাল আপডেট হলে অ্যাপ আবার ইনস্টল করতে হয় না। অ্যাপ যা বাড়তি দেয়: ক্যামেরা বা গ্যালারি থেকে
ছবি / ভিডিও, GPS, আর ভিডিও পাঠানোর সময় একটা নোটিফিকেশন দেখিয়ে অ্যাপ পিছনে বা স্ক্রিন বন্ধ থাকলেও পাঠানো চালিয়ে যাওয়া
(দুই ধাপে পাঠানোর ধাপ ২, `docs/mobile-survey/PLAN.md` section 14)।

## What it is

- A full-screen web view of `https://design.evergreensolar.co.in/survey-app` (sign-in: the engineer's mobile + code,
  as on `/field`). The pages, the form and the sending all come from the portal, so a portal update reaches the app
  at once: rebuild the APK only for changes in this folder.
- Only the portal's own pages open inside the app; any other link (call, WhatsApp, maps) opens in its own app.
- **Photos / videos / documents:** the page's file buttons open a chooser with the camera (photo or video, saved to
  Pictures / Movies → "Evergreen Survey" on the phone as well) and the gallery / files.
- **GPS:** asked for once; only the portal's pages may read it.
- **Sending in the background:** while a survey still has photos or videos to send, the page calls
  `EvergreenApp.setUploading(true, text)` (`components/survey/sender.tsx`); the app then shows a notification
  ("ভিডিও ২টা যাচ্ছে · 4.0 MB / 12 MB") and keeps running with the screen off (a foreground service, at most
  3 hours at a time). When everything is in, the notification goes away.
- Android 7 (API 24) or newer. Permissions: internet, camera, location, notifications, background sending.

## Install (testing)

Send `EvergreenSurvey-1.2.apk (or a later one)` to the phone (WhatsApp / Drive / cable), open it, allow "Install unknown apps" for
the app you opened it from, install. First start: allow camera, location and notifications.

## Build

Needs JDK 17+, Gradle 8.9+ and the Android SDK (platform 35, build-tools 35).

```bash
cd mobile/android
echo "sdk.dir=/path/to/android-sdk" > local.properties
gradle assembleRelease -PsigningStore=/path/evergreen-survey.jks -PsigningStorePassword=… -PsigningKeyAlias=evergreen-survey -PsigningKeyPassword=…
# → app/build/outputs/apk/release/app-release.apk
```

- Another portal address: add `-PportalUrl=https://…`.
- **The signing key is not in the repository** (and must never be). Every update must be signed with the same key,
  or phones refuse to update it (they would have to uninstall first, losing surveys not yet sent). Keep the
  keystore and its password in the company's password manager. Raise `versionCode` in `app/build.gradle` for each
  release.

## Versions

- **1.2** (versionCode 3): the same app as 1.1, renumbered so phones update to it; every survey feature added since
  1.1 (guided measuring with the phone's sensors, reading the tape from a photo, north, connect ends, optional
  photos) comes from the portal.
- **1.1** (versionCode 2): the photo crash fixed.
- **1.0** (versionCode 1): first release.
