# Put the 3D quotation on the main website (WordPress)

**সংক্ষেপে (বাংলা):** মূল ওয়েবসাইট `evergreensolar.co.in`-এ একটা পেজ বানিয়ে (যেমন `/get-quote`) নিচের কোডটা
বসালে কাস্টমার ওই পেজ থেকে বেরোবে না — নাম ও মোবাইল, OTP, 3D সিস্টেম, দাম, কোটেশন সব ওই পেজের ভেতরেই হবে।
ঠিকানার বারে `evergreensolar.co.in` থাকবে, তাই bounce rate বাড়বে না। এটা শুধু `evergreensolar.co.in` আর
`www.evergreensolar.co.in`-এ চলবে; অন্য কোনো সাইট বসাতে চাইলে ব্রাউজার আটকে দেবে।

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

## Step by step (WordPress)

1. **Pages → Add New.** Title: `Get a Quote` (Bengali: `কোটেশন নিন`). Permalink (slug): `get-quote`.
2. **Template:** choose a full-width template without a sidebar, e.g. *Full Width*, *Elementor Full Width*
   or *Elementor Canvas* (Canvas has no site header at all; Full Width keeps the menu). Page title: hide it if the
   theme allows.
3. **Add the code** with whichever editor the site uses:
   - Block editor (Gutenberg): add a **Custom HTML** block and paste the code below.
   - Elementor: drag the **HTML** widget into a full-width section (padding 0) and paste the code.
   - WPCode plugin ("Insert Headers and Footers" → **+ Add Snippet** → *HTML Snippet*, the "Get code" option):
     paste the code, set *Insert Method* to **Shortcode**, save, and put the shortcode it gives you
     (e.g. `[wpcode id="123"]`) on the `get-quote` page.
   - Hostinger Website Builder: **Add element → Embed code**, paste the code, make the element full width.
4. **Publish**, open `https://evergreensolar.co.in/get-quote` on a phone and on a computer.
5. Point the site's "Get a quote" / "Free quotation" buttons and menu items to `/get-quote` (not to the design
   subdomain).

## The code (copy all of it)

```html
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
  /* the quotation takes the whole screen below the site's header */
  #evg-quote { width: 100%; max-width: 100%; margin: 0; padding: 0; --evg-offset: 0px; }
  #evg-quote iframe {
    display: block; width: 100%; border: 0;
    height: calc(100vh - var(--evg-offset));
    height: calc(100dvh - var(--evg-offset));
    min-height: 560px;
  }
</style>
<script>
  // If the theme's header stays on screen while scrolling (sticky), leave room for it.
  (function () {
    var box = document.getElementById("evg-quote");
    var header = document.querySelector("header.sticky, .elementor-sticky--active, .site-header.is-sticky, #masthead.sticky");
    function fit() { box.style.setProperty("--evg-offset", (header ? header.offsetHeight : 0) + "px"); }
    fit(); window.addEventListener("resize", fit);
  })();
</script>
```

Notes on the code:

- `allow="autoplay"` lets the voice guide play; `clipboard-write` and `web-share` let the share/copy buttons work.
- `data-no-lazy` / `data-skip-lazy` stop LiteSpeed Cache, WP Rocket and similar plugins from lazy-loading the frame
  (a lazy-loaded frame can stay blank).
- The configurator is built for the full screen. Keep the frame full width with no padding around it; on a phone the
  frame scrolls on its own.
- If the header is not sticky, the script does nothing and the frame is one screen high (the visitor scrolls the
  page once past the header, then works inside the frame). To fix the room for a header by hand instead, change
  `--evg-offset: 0px` to its height, e.g. `--evg-offset: 80px`.

## If something does not work

| What you see | Cause | Fix |
|---|---|---|
| Blank / grey frame, console says "frame-ancestors" | Page not on `https://evergreensolar.co.in` or `https://www.evergreensolar.co.in` (http, a staging address, another domain) | Use the live https address, or see "Another domain" |
| Frame blank until scrolled, or never loads | A cache / speed plugin lazy-loads iframes | Exclude the iframe (`design.evergreensolar.co.in`) from lazy load in the plugin |
| Frame blocked by a cookie banner | Cookie-consent plugin blocks iframes until consent | Mark `design.evergreensolar.co.in` as necessary / allowed |
| Asked for the OTP again and again | The main site is on http, or the browser blocks all cookies | Serve the main site on https |
| "Please open this link in a web browser" | A tool or bot, not a browser | Expected; real visitors are not affected |

## Another domain

The allowed websites are set when the design portal is built. To allow another (https) address, set
`EMBED_ORIGINS` in the portal's environment before **Redeploy**, with every allowed address separated by spaces, e.g.

```
EMBED_ORIGINS=https://evergreensolar.co.in https://www.evergreensolar.co.in https://new.example.in
```

Without it, only the two addresses above are allowed. Never add a site you do not control.

## What the portal does (for the developer)

- `next.config.ts`: `/q/*` and `/quote` send `frame-ancestors 'self' https://evergreensolar.co.in https://www.evergreensolar.co.in`
  (no `X-Frame-Options` there, since it cannot list sites); the customer APIs `/api/q/*` send `frame-ancestors 'none'`.
- The customer session cookie is `SameSite=Lax`; the main site and the portal are the same site, so the browser
  sends it inside the frame.
- Inside a frame the configurator opens the quotation PDF in a new tab instead of replacing the frame.
- Tested in Chromium: the page framed by `https://www.evergreensolar.co.in` → start, OTP, configurator and prices all
  work and the address bar stays on the main site; framed by another site → blocked.
