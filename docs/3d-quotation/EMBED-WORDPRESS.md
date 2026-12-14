# Put the 3D quotation on the main website (WordPress)

**সংক্ষেপে (বাংলা):** মূল ওয়েবসাইট `evergreensolar.co.in`-এ একটা পেজ বানিয়ে (যেমন `/get-quote`) নিচের কোডটা
বসালে কাস্টমার ওই পেজ থেকে বেরোবে না — নাম ও মোবাইল, OTP, 3D সিস্টেম, দাম, কোটেশন সব ওই পেজের ভেতরেই হবে।
ঠিকানার বারে `evergreensolar.co.in` থাকবে, তাই bounce rate বাড়বে না। এটা শুধু `evergreensolar.co.in` আর
`www.evergreensolar.co.in`-এ চলবে; অন্য কোনো সাইট বসাতে চাইলে ব্রাউজার আটকে দেবে।
সবচেয়ে সহজ: [`wordpress/evergreen-quote.zip`](wordpress/evergreen-quote.zip) প্লাগইনটা আপলোড করে চালু করুন, তারপর
পেজে শুধু `[evergreen_quote]` লিখুন। ফ্রেম সবসময় হেডারের নিচের পুরো স্ক্রিন জুড়ে থাকবে, ভেতরে স্ক্রল করলে বাইরের পেজ
(ফুটার) নড়বে না, আর প্রতিটা পরের ধাপে ফ্রেমটা নিজে থেকে হেডারের ঠিক নিচে চলে আসবে।

---

## What you get

- The page `https://design.evergreensolar.co.in/quote` (name + mobile → OTP → the 3D configurator → the quotation)
  runs inside a page of the main website. The visitor never leaves `evergreensolar.co.in`.
- The design portal allows this only for `https://evergreensolar.co.in` and `https://www.evergreensolar.co.in`
  (header `Content-Security-Policy: frame-ancestors`). Any other website that tries to show it gets a blank frame.
- Logging in with the OTP works inside the frame (both addresses are the same site, `evergreensolar.co.in`).
- Links that sales send on WhatsApp still open on `design.evergreensolar.co.in` as before; nothing changes there.

## Requirements

1. The main website must open on **https** (not http). The frame is refused on an http page.
2. The page must be on `evergreensolar.co.in` or `www.evergreensolar.co.in`. For any other address, see
   "Another domain" below.

## How it behaves (what was fixed in December 2026)

- **The frame is always exactly the visible screen below the site's header.** No small first page, no big second
  page that pushes the footer into view. The script finds the header by itself (sticky or fixed, the WordPress
  admin bar too) and works it out again when the screen turns or changes size. When a phone keyboard opens, the
  frame keeps its size so the page does not jump while the customer types.
- **Scrolling inside the quotation stays inside it.** When the customer reaches the end of a page inside the frame,
  the website behind does not start scrolling (before, the footer slid in). Tested: without the fix the page moved
  1040 px on a mouse wheel inside the frame, with it 0 px.
- **Every next step brings the whole frame into view.** After "continue" (OTP page, the 3D page, review, done) the
  website scrolls so the frame's top sits right under the header. The first page is left where the visitor is.
- The quotation tells the website only "a page is ready" / "next step" — no name, no mobile number, no link — and only
  to `evergreensolar.co.in` / `www.evergreensolar.co.in` (`EMBED_ORIGINS`). The website's script listens only to
  `https://design.evergreensolar.co.in` and only to its own frame.

## Why a frame, and not a separate WordPress page that calls the API

A WordPress page that talks to the portal's API from the browser looks attractive, but:

- "Only requests from evergreensolar.co.in" cannot be enforced for an API: the `Origin` header is checked by browsers,
  and any script or bot can send `Origin: https://evergreensolar.co.in`. It would look locked and not be.
- The 3D configurator, the voice guide, the OTP and the server-side prices would all have to be built a second time in
  WordPress and kept in step with the portal forever. Prices are worked out only on the portal's server; a second copy
  of the screens is a second place for mistakes.
- With the frame, the customer still never leaves `evergreensolar.co.in`, every update to the portal shows up on the
  website at once, and the portal's protection (OTP, rate limits, the IP shield) covers it.

## Step by step (WordPress)

1. **Pages → Add New.** Title: `Get a Quote` (Bengali: `কোটেশন নিন`). Permalink (slug): `get-quote`.
2. **Template:** a full-width template without a sidebar, e.g. *Full Width*, *Elementor Full Width* or
   *Elementor Canvas* (Canvas has no site header at all; Full Width keeps the menu). Hide the page title if the theme
   allows. Put nothing else on the page, or only a short line above the quotation.
3. **Add the quotation**, one of these ways:
   - **Shortcode (easiest to keep):** Plugins → Add New → **Upload Plugin** → choose
     [`wordpress/evergreen-quote.zip`](wordpress/evergreen-quote.zip) → Install → **Activate**. Then put
     `[evergreen_quote]` on the page (Block editor: a **Shortcode** block; Elementor: the **Shortcode** widget, in a
     full-width section with padding 0). A salesperson's own link: `[evergreen_quote ref="their-code"]` (the code
     from their personal link `…/quote/<code>`).
   - **Custom HTML:** Block editor → **Custom HTML** block; Elementor → **HTML** widget; WPCode → *HTML Snippet* with
     *Insert Method* **Shortcode**; Hostinger Website Builder → **Embed code**. Paste the code below.
4. **Publish**, open `https://evergreensolar.co.in/get-quote` on a phone and on a computer.
5. Point the site's "Get a quote" / "Free quotation" buttons and menu items to `/get-quote`.

If you used the old code from this page before, **replace it** with the new one (or the shortcode): the old code did
not have the scroll fixes.

## The code (copy all of it)

The same as [`wordpress/get-quote.html`](wordpress/get-quote.html).

```html
<!-- Evergreen Solar: the 3D quotation inside the main website. Paste all of this into a Custom HTML block. -->
<div id="evg-quote">
  <iframe
    src="https://design.evergreensolar.co.in/quote"
    title="Evergreen Solar — 3D solar quotation"
    allow="autoplay; clipboard-write; fullscreen; web-share"
    referrerpolicy="strict-origin-when-cross-origin"
    loading="eager"
    data-no-lazy="1" data-skip-lazy="1"></iframe>
</div>
<style>
  /* the quotation always fills the screen below the site's header: no small first page, no footer showing */
  #evg-quote { width: 100%; max-width: 100%; margin: 0; padding: 0; scroll-margin-top: 0; }
  #evg-quote iframe { display: block; width: 100%; border: 0; height: 100vh; height: 100dvh; min-height: 420px; background: #f8fafc; }
</style>
<script>
(function () {
  var PORTAL = "https://design.evergreensolar.co.in"; // the only site this page listens to
  var box = document.getElementById("evg-quote");
  var frame = box && box.querySelector("iframe");
  if (!frame) return;

  // How much of the top of the screen stays covered while scrolling: a sticky / fixed header, the WordPress
  // admin bar … (whatever is position fixed or sticky at the very top).
  function topCover() {
    var y = 0, x = Math.round(window.innerWidth / 2);
    for (var round = 0; round < 4; round++) {
      var els = document.elementsFromPoint(x, y + 1), hit = 0;
      for (var i = 0; i < els.length && !hit; i++) {
        for (var el = els[i]; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
          if (el === frame || el.contains(frame)) break;
          var pos = getComputedStyle(el).position;
          if (pos === "fixed" || pos === "sticky") {
            var r = el.getBoundingClientRect();
            if (r.top <= y + 1 && r.bottom > y + 1 && r.height < window.innerHeight * 0.4) hit = r.bottom;
            break;
          }
        }
      }
      if (!hit || hit <= y) break;
      y = hit;
    }
    return Math.max(0, Math.round(y));
  }

  // The frame is exactly as tall as the visible part of the screen below that header.
  var lastW = 0, lastH = 0;
  function fit(force) {
    var w = window.innerWidth, h = window.innerHeight;
    // a phone's keyboard makes the screen shorter: keep the size, so the page does not jump while typing
    if (!force && w === lastW && h < lastH - 120) return;
    lastW = w; lastH = h;
    frame.style.height = Math.max(420, h - topCover()) + "px";
  }

  // Next step inside the quotation: bring the whole frame into view, its top just under the header.
  function bringIntoView() {
    fit(true);
    var go = function (smooth) {
      var off = frame.getBoundingClientRect().top - topCover();
      if (Math.abs(off) > 2) window.scrollTo({ top: window.pageYOffset + off, behavior: smooth ? "smooth" : "auto" });
    };
    go(true);
    // some headers turn sticky only after the page has scrolled: measure again once it has
    setTimeout(function () { fit(true); go(true); }, 700);
  }

  var pages = 0;
  window.addEventListener("message", function (e) {
    if (e.origin !== PORTAL || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.evg === "ready") { pages += 1; if (pages > 1) bringIntoView(); }   // a new page in the frame (OTP, the 3D …)
    else if (d.evg === "step") bringIntoView();                               // a new step on the same page
  });
  window.addEventListener("resize", function () { fit(false); });
  window.addEventListener("orientationchange", function () { setTimeout(function () { fit(true); }, 300); });
  if (document.readyState === "complete") fit(true); else window.addEventListener("load", function () { fit(true); });
  fit(true);
})();
</script>
```

Notes on the code:

- `allow="autoplay"` lets the voice guide play; `clipboard-write` and `web-share` let the share/copy buttons work.
- `data-no-lazy` / `data-skip-lazy` stop LiteSpeed Cache, WP Rocket and similar plugins from lazy-loading the frame
  (a lazy-loaded frame can stay blank). If a speed plugin "delays JavaScript", exclude `evg-quote` from it.
- Keep the frame full width with no padding around it.
- Nothing here needs changing for a sticky header, a fixed header or no header: the script measures it.

## If something does not work

| What you see | Cause | Fix |
|---|---|---|
| Blank / grey frame, console says "frame-ancestors" | Page not on `https://evergreensolar.co.in` or `https://www.evergreensolar.co.in` (http, a staging address, another domain) | Use the live https address, or see "Another domain" |
| Frame blank until scrolled, or never loads | A cache / speed plugin lazy-loads iframes | Exclude the iframe (`design.evergreensolar.co.in`) from lazy load in the plugin |
| Frame blocked by a cookie banner | Cookie-consent plugin blocks iframes until consent | Mark `design.evergreensolar.co.in` as necessary / allowed |
| Asked for the OTP again and again | The main site is on http, or the browser blocks all cookies | Serve the main site on https |
| "Please open this link in a web browser" | A tool or bot, not a browser | Expected; real visitors are not affected |
| The page still scrolls to the footer, or does not move on the next step | The old code is still on the page, or a speed plugin delays the script | Replace it with the new code / shortcode; exclude `evg-quote` from "delay JavaScript" |
| "Your internet address is blocked for a while" inside the frame | The IP shield blocked that address (see the portal's Logs → Security) | Unblock it there; add the office's address to "Never block" |

## Another domain

The allowed websites are set when the design portal is built. To allow another (https) address, set
`EMBED_ORIGINS` in the portal's environment before **Redeploy**, with every allowed address separated by spaces, e.g.

```
EMBED_ORIGINS=https://evergreensolar.co.in https://www.evergreensolar.co.in https://new.example.in
```

Without it, only the two addresses above are allowed. Never add a site you do not control.

## What the portal does (for the developer)

- `next.config.ts`: `/q/*`, `/quote` and `/quote/<code>` send `frame-ancestors 'self' https://evergreensolar.co.in https://www.evergreensolar.co.in`
  (no `X-Frame-Options` there, since it cannot list sites); the customer APIs `/api/q/*` send `frame-ancestors 'none'`.
- The customer session cookie is `SameSite=Lax`; the main site and the portal are the same site, so the browser
  sends it inside the frame.
- Inside a frame the configurator opens the quotation PDF in a new tab instead of replacing the frame.
- `components/embed/EmbedBridge.tsx` (in `app/quote/layout.tsx` and `app/q/layout.tsx`): inside a frame it sets
  `overscroll-behavior: contain` and posts `{evg:"ready"}` on every page and `{evg:"step"}` on each configurator step,
  only to the `EMBED_ORIGINS` sites (`NEXT_PUBLIC_EMBED_ORIGINS`, set from it in `next.config.ts`).
- Tested in Chromium (December 2026), the website page with a sticky header, a fixed header (phone size) and a plain
  header: the frame is the screen height minus the header; a mouse wheel inside it does not scroll the website; the
  next page puts the frame right under the header with the footer out of sight.
- Tested earlier in Chromium: the page framed by `https://www.evergreensolar.co.in` → start, OTP, configurator and prices all
  work and the address bar stays on the main site; framed by another site → blocked.
