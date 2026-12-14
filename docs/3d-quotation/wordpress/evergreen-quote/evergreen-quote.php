<?php
/**
 * Plugin Name: Evergreen Solar — 3D quotation
 * Description: Shows the 3D solar quotation (design.evergreensolar.co.in) on any page with the shortcode [evergreen_quote]. A salesperson's own link: [evergreen_quote ref="their-code"].
 * Version: 1.0.0
 * Author: Evergreen Solar
 *
 * Install: zip this folder (evergreen-quote/evergreen-quote.php), then Plugins → Add New → Upload Plugin → Activate.
 * Nothing is stored and nothing is sent anywhere by WordPress: the page only shows the quotation in a frame.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

function evergreen_quote_shortcode( $atts ) {
	$atts = shortcode_atts( array( 'ref' => '' ), $atts, 'evergreen_quote' );
	$src  = 'https://design.evergreensolar.co.in/quote';
	if ( preg_match( '/^[a-z2-9]{8,24}$/', $atts['ref'] ) ) {
		$src .= '/' . $atts['ref'];
	}
	ob_start();
	?>
<div id="evg-quote">
  <iframe
    src="<?php echo esc_url( $src ); ?>"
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
	<?php
	return ob_get_clean();
}
add_shortcode( 'evergreen_quote', 'evergreen_quote_shortcode' );

// Speed plugins must not lazy-load or delay the frame or its script.
add_filter( 'rocket_delay_js_exclusions', function ( $list ) { $list[] = 'evg-quote'; return $list; } );
