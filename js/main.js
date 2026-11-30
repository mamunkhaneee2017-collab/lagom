// main.js — small site-wide behaviors
(function () {
  // Footer copyright year
  var yearEl = document.querySelector('[data-year]');
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  // Mark the current page's nav link for assistive tech / styling
  var here = location.pathname.split('/').pop() || 'index.html';
  if (here.indexOf('news-') === 0) here = 'news.html';
  document.querySelectorAll('.main-nav a, .mobile-nav a').forEach(function (link) {
    var target = link.getAttribute('href').split('/').pop();
    if (target === here) link.setAttribute('aria-current', 'page');
  });

  // Back-to-top button: appears after scrolling down, scrolls back up on click
  var backToTop = document.querySelector('.back-to-top');
  if (backToTop) {
    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var toggleBackToTop = function () {
      backToTop.classList.toggle('is-visible', window.scrollY > 480);
    };
    window.addEventListener('scroll', toggleBackToTop, { passive: true });
    toggleBackToTop();
    backToTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    });
  }
})();
