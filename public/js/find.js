(function () {
  var list = document.getElementById('venues');
  var items = Array.prototype.slice.call(list.querySelectorAll('.venue'));
  var byId = {};
  items.forEach(function (li) { byId[li.dataset.id] = li; });
  var input = document.getElementById('q');
  var count = document.getElementById('result-count');
  var empty = document.getElementById('empty');
  var locate = document.getElementById('locate');
  var markers = {};
  var map = null;

  if (window.L) {
    map = L.map('map', { scrollWheelZoom: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    var icon = L.divIcon({ className: 'map-pin', iconSize: [18, 18] });
    items.forEach(function (li) {
      var name = li.querySelector('.venue-name').textContent;
      var mk = L.marker([+li.dataset.lat, +li.dataset.lng], { icon: icon, title: name }).bindPopup('<strong>' + name + '</strong>');
      mk.on('click', function () { highlight(li); });
      markers[li.dataset.id] = mk;
    });
  }

  function visible() { return items.filter(function (li) { return !li.hidden; }); }
  function highlight(li) {
    items.forEach(function (x) { x.classList.remove('active'); });
    li.classList.add('active');
    li.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function syncMap() {
    if (!map) return;
    var vis = visible();
    items.forEach(function (li) {
      var mk = markers[li.dataset.id];
      if (li.hidden) mk.remove(); else mk.addTo(map);
    });
    var pts = (vis.length ? vis : items).slice(0, 5).map(function (li) { return [+li.dataset.lat, +li.dataset.lng]; });
    if (pts.length === 1) map.setView(pts[0], 12);
    else map.fitBounds(pts, { padding: [30, 30], maxZoom: 12 });
  }

  // Show results in the order given: [{ id, miles }]
  function show(results, message, isEmpty) {
    var keep = {};
    results.forEach(function (r, i) {
      var li = byId[r.id];
      keep[r.id] = true;
      li.hidden = false;
      li.querySelector('.distance').textContent = r.miles != null ? r.miles.toFixed(1) + ' miles away' : '';
      list.appendChild(li);
    });
    items.forEach(function (li) { if (!keep[li.dataset.id]) { li.hidden = true; list.appendChild(li); } });
    items = Array.prototype.slice.call(list.querySelectorAll('.venue'));
    count.textContent = message;
    empty.hidden = !isEmpty;
    syncMap();
  }

  var seq = 0;
  function search(q) {
    var mine = ++seq;
    q = (q || '').trim();
    var url = new URL(location.href);
    if (q) url.searchParams.set('q', q); else url.searchParams.delete('q');
    history.replaceState(null, '', url);
    if (!q) {
      show(Object.keys(byId).map(function (id) { return { id: id }; }), Object.keys(byId).length + ' venues serving Barrel & Stone', false);
      return;
    }
    count.textContent = 'Searching…';
    fetch('/api/find?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (j) {
      if (mine !== seq) return;
      var n = j.results.length, word = n === 1 ? 'venue' : 'venues';
      if (j.mode === 'match') show(j.results, n + ' ' + word + ' matching “' + q + '”' + (j.place ? ', nearest first' : ''), false);
      else if (j.mode === 'nearest') show(j.results, 'No Barrel & Stone venue in ' + j.place + ' yet. Here are the nearest.', false);
      else show([], '', true);
    }).catch(function () {
      if (mine === seq) count.textContent = 'Search isn’t working right now. Try again in a moment.';
    });
  }

  var timer;
  input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { search(input.value); }, 400); });
  input.form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(timer); search(input.value); });
  syncMap();

  function miles(a, b, c, d) {
    var r = Math.PI / 180;
    var x = Math.sin((c - a) * r / 2), y = Math.sin((d - b) * r / 2);
    return 2 * 3959 * Math.asin(Math.sqrt(x * x + Math.cos(a * r) * Math.cos(c * r) * y * y));
  }
  if (locate) {
    if (!('geolocation' in navigator)) { locate.hidden = true; return; }
    locate.addEventListener('click', function () {
      locate.textContent = 'Finding you…';
      navigator.geolocation.getCurrentPosition(function (pos) {
        var lat = pos.coords.latitude, lng = pos.coords.longitude;
        input.value = '';
        var res = Object.keys(byId).map(function (id) {
          var li = byId[id];
          return { id: id, miles: miles(lat, lng, +li.dataset.lat, +li.dataset.lng) };
        }).sort(function (a, b) { return a.miles - b.miles; });
        show(res, 'Venues nearest to you', false);
        locate.textContent = 'Use my location';
      }, function () {
        locate.textContent = 'Use my location';
        count.textContent = 'We couldn’t get your location. Search by postcode or town instead.';
      }, { timeout: 8000 });
    });
  }
})();
