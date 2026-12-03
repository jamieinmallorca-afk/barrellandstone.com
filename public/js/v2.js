// V2 menu filters
(function () {
  var chips = document.querySelectorAll('.v2-chip');
  var items = document.querySelectorAll('#v2-menu .v2-item');
  var empty = document.getElementById('v2-empty');
  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      chips.forEach(function (x) { x.setAttribute('aria-pressed', String(x === c)); });
      var f = c.getAttribute('data-filter');
      var shown = 0;
      items.forEach(function (it) {
        var tags = (' ' + it.getAttribute('data-tags') + ' ');
        var ok = f === 'all' || tags.indexOf(' ' + f + ' ') !== -1 || (f === 'V' && tags.indexOf(' VG ') !== -1);
        it.hidden = !ok;
        if (ok) shown++;
      });
      empty.hidden = shown > 0;
    });
  });
})();
