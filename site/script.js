(() => {
  const dialog = document.getElementById('lightbox');
  const dialogImg = dialog ? dialog.querySelector('img') : null;
  const dialogCaption = dialog ? dialog.querySelector('figcaption') : null;
  const closeButton = dialog ? dialog.querySelector('.lightbox-close') : null;

  const isMobileLightbox = () => window.matchMedia('(max-width: 680px)').matches;
  const resetZoom = () => {
    dialog?.classList.remove('is-zoomed');
    dialogImg?.style.removeProperty('--zoom-w');
  };
  const closeLightbox = () => {
    if (dialog && dialog.open) dialog.close();
  };

  if (dialog && dialogImg && dialogCaption) {
    document.querySelectorAll('[data-zoom]').forEach((button) => {
      button.addEventListener('click', () => {
        const src = button.getAttribute('data-zoom');
        if (!src) return;
        const img = button.querySelector('img');
        resetZoom();
        dialogImg.src = src;
        dialogImg.alt = img ? img.alt : '';
        dialogCaption.textContent = button.getAttribute('data-caption') || (img ? img.alt : '');
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      });
    });

    // 모바일: 이미지를 탭하면 화면에 맞춘 크기와 읽기 좋은 확대 크기를 오간다.
    dialogImg.addEventListener('click', (event) => {
      if (!isMobileLightbox()) return;
      if (!dialog.classList.contains('is-zoomed')) {
        const nw = dialogImg.naturalWidth;
        const nh = dialogImg.naturalHeight;
        if (!nw || !nh) return;
        const zoomW = nw > nh
          ? Math.max(960, Math.min(nw, 1200))
          : Math.min(Math.max(nw, 560), 760);
        const before = dialogImg.getBoundingClientRect();
        const relX = Math.min(1, Math.max(0, (event.clientX - before.left) / before.width));
        const relY = Math.min(1, Math.max(0, (event.clientY - before.top) / before.height));
        dialogImg.style.setProperty('--zoom-w', `${zoomW}px`);
        dialog.classList.add('is-zoomed');
        requestAnimationFrame(() => {
          const rect = dialogImg.getBoundingClientRect();
          const dialogRect = dialog.getBoundingClientRect();
          const left = rect.left - dialogRect.left + dialog.scrollLeft;
          const top = rect.top - dialogRect.top + dialog.scrollTop;
          dialog.scrollLeft = Math.max(0, left + relX * rect.width - dialog.clientWidth / 2);
          dialog.scrollTop = Math.max(0, top + relY * rect.height - dialog.clientHeight / 2);
        });
      } else {
        resetZoom();
        dialog.scrollTo(0, 0);
      }
    });

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeLightbox();
    });
    closeButton?.addEventListener('click', closeLightbox);
    dialog.addEventListener('close', () => {
      resetZoom();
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

  // 최신 릴리즈를 찾아 다운로드 버튼과 버전 표기를 갱신한다.
  // 실패하면 HTML에 적힌 최신 버전 링크를 그대로 둔다.
  const releaseApi = 'https://api.github.com/repos/woung717/genshin_overlay/releases/latest';
  const downloadLink = document.querySelector('[data-latest-download]');
  const versionLabels = Array.from(document.querySelectorAll('[data-release-version]'));

  const applyLatestRelease = (release) => {
    if (!release || typeof release.tag_name !== 'string') return;
    const tag = release.tag_name;
    const version = tag.replace(/^v/i, '');
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const zipAssets = assets.filter((asset) => asset && typeof asset.browser_download_url === 'string' && /\.zip$/i.test(asset.name || ''));
    const windowsZip = zipAssets.find((asset) => /windows/i.test(asset.name || '')) || zipAssets[0];
    if (downloadLink) {
      if (windowsZip) downloadLink.href = windowsZip.browser_download_url;
      else if (typeof release.html_url === 'string') downloadLink.href = release.html_url;
    }
    versionLabels.forEach((label) => {
      label.textContent = (label.textContent || '').replace(/v\d+\.\d+\.\d+/g, `v${version}`);
    });
  };

  if (downloadLink || versionLabels.length) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 5000) : null;
    fetch(releaseApi, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller ? controller.signal : undefined,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then(applyLatestRelease)
      .catch(() => {})
      .finally(() => {
        if (timer) window.clearTimeout(timer);
      });
  }
})();
