// Records how a visitor reached the site (UTM tags, ad click IDs, referring site)
// so enquiries can show which marketing channel they came from.
// First visit is kept for 90 days; the latest visit for the browser session.
// Nothing is sent anywhere until the visitor submits a form or books a call.
(function () {
  var KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid', 'li_fat_id'];
  function store(kind) { try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch (e) { return null; } }
  function read(s, k) { try { return s ? JSON.parse(s.getItem(k) || 'null') : null; } catch (e) { return null; } }
  function write(s, k, v) { try { if (s) s.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var params = {};
  var q = new URLSearchParams(location.search);
  KEYS.forEach(function (k) { if (q.get(k)) params[k] = q.get(k).slice(0, 150); });
  var ref = document.referrer && document.referrer.indexOf(location.origin) !== 0 ? document.referrer : '';
  var isNewTouch = Object.keys(params).length > 0 || !!ref;
  var touch = { at: new Date().toISOString(), landing: location.pathname + location.search, referrer: ref, params: params };

  var local = store('local'), session = store('session');
  var first = read(local, 'bs_att_first');
  if (!first || (first.exp && first.exp < Date.now())) {
    first = touch; first.exp = Date.now() + 90 * 864e5;
    write(local, 'bs_att_first', first);
  }
  var last = read(session, 'bs_att_last');
  if (!last || isNewTouch) write(session, 'bs_att_last', touch);
  var pages = (read(session, 'bs_att_pages') || 0) + 1;
  write(session, 'bs_att_pages', pages);

  window.bsAttribution = function () {
    return { first: read(local, 'bs_att_first'), last: read(session, 'bs_att_last'), pages: read(session, 'bs_att_pages') || 1 };
  };
  // Fill hidden fields on any form that asks for it.
  document.addEventListener('submit', function (e) {
    var f = e.target.querySelector && e.target.querySelector('input[name="attribution"]');
    if (f) f.value = JSON.stringify(window.bsAttribution());
  }, true);
})();
