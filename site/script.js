(() => {
  const dialog = document.getElementById('lightbox');
  const dialogImg = dialog ? dialog.querySelector('img') : null;
  const dialogCaption = dialog ? dialog.querySelector('figcaption') : null;
  const closeButton = dialog ? dialog.querySelector('.lightbox-close') : null;

  const closeLightbox = () => {
    if (dialog && dialog.open) dialog.close();
  };

  if (dialog && dialogImg && dialogCaption) {
    document.querySelectorAll('[data-zoom]').forEach((button) => {
      button.addEventListener('click', () => {
        const src = button.getAttribute('data-zoom');
        if (!src) return;
        const img = button.querySelector('img');
        dialogImg.src = src;
        dialogImg.alt = img ? img.alt : '';
        dialogCaption.textContent = button.getAttribute('data-caption') || (img ? img.alt : '');
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      });
    });

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeLightbox();
    });
    closeButton?.addEventListener('click', closeLightbox);
    dialog.addEventListener('close', () => {
      dialogImg.removeAttribute('src');
    });
  }

  // 목차 활성 표시: 현재 화면에 가장 많이 걸친 섹션을 강조한다.
  const navLinks = Array.from(document.querySelectorAll('[data-nav]'));
  const targets = navLinks
    .filter((link) => link.getAttribute('data-nav') !== 'top')
    .map((link) => document.getElementById(link.getAttribute('data-nav') || ''))
    .filter(Boolean);

  const setActive = (id) => {
    navLinks.forEach((link) => {
      const active = link.getAttribute('data-nav') === id;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  };

  if ('IntersectionObserver' in window && targets.length) {
    const visible = new Map();
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) visible.set(entry.target.id, entry.intersectionRatio);
        else visible.delete(entry.target.id);
      });
      let bestId = 'top';
      let bestRatio = -1;
      visible.forEach((ratio, id) => {
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestId = id;
        }
      });
      if (visible.size > 0) setActive(bestId);
    }, { rootMargin: '-18% 0px -55% 0px', threshold: [0, 0.15, 0.35, 0.6, 1] });

    targets.forEach((target) => observer.observe(target));
    window.addEventListener('scroll', () => {
      if (window.scrollY < 260) setActive('top');
    }, { passive: true });
  }
})();
