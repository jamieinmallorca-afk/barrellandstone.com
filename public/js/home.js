// Homepage behaviour: pizza collection filters, partner logo carousel, journey animation.
(function () {
  var range = document.getElementById('range');
  if (range) {
    var cards = Array.prototype.slice.call(range.querySelectorAll('.photos figure'));
    var filters = Array.prototype.slice.call(range.querySelectorAll('[data-filter]'));
    var toggle = range.querySelector('.collection-toggle');
    var count = range.querySelector('.collection-count');
    var category = 'All', expanded = false;
    var render = function () {
      var matches = cards.filter(function (c) { return category === 'All' || c.dataset.category.split(' ').indexOf(category) !== -1; });
      cards.forEach(function (c) { c.hidden = matches.indexOf(c) === -1 || (!expanded && matches.indexOf(c) >= 8); });
      count.textContent = 'Showing ' + (expanded ? matches.length : Math.min(8, matches.length)) + ' of ' + matches.length + ' products';
      toggle.hidden = matches.length <= 8;
      toggle.textContent = expanded ? 'Show fewer products' : (category === 'All' ? 'View full collection' : 'View all ' + category.toLowerCase() + ' products');
      toggle.setAttribute('aria-expanded', String(expanded));
    };
    filters.forEach(function (b) {
      b.addEventListener('click', function () {
        category = b.dataset.filter; expanded = false;
        filters.forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        render();
      });
    });
    toggle.addEventListener('click', function () {
      expanded = !expanded; render();
      if (!expanded) range.scrollIntoView({ block: 'start' });
    });
    range.querySelectorAll('.ingredient-toggle').forEach(function (b) {
      b.addEventListener('click', function () {
        var p = document.getElementById(b.getAttribute('aria-controls'));
        var open = p.classList.toggle('expanded');
        b.setAttribute('aria-expanded', String(open));
        b.textContent = open ? 'Less detail' : 'Full details';
      });
    });
    render();
  }

  document.querySelectorAll('.partner-carousel-toggle').forEach(function (button) {
    button.addEventListener('click', function () {
      var paused = button.closest('.partner-carousel').classList.toggle('is-paused');
      button.setAttribute('aria-pressed', String(paused));
      button.textContent = paused ? 'Resume scrolling' : 'Pause scrolling';
    });
  });

  var journey = document.querySelector('.partner-journey');
  if (journey && 'IntersectionObserver' in window) {
    var observer = new IntersectionObserver(function (entries) {
      if (entries.some(function (e) { return e.isIntersecting; })) { journey.classList.add('journey-animate'); observer.disconnect(); }
    }, { threshold: 0.25 });
    observer.observe(journey);
  }
})();
