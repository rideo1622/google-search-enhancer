'use strict';

(() => {
  const DEFAULT_RESULT_COUNT = 100;
  const MAX_RESULT_COUNT = 100;
  const GOOGLE_PAGE_SIZE = 10;
  const LOG_PREFIX = '[Google Search 100 Results]';
  const PRELOAD_MARGIN = '0px 0px 1500px 0px';
  const RESULT_CONTAINER_SELECTORS = ['#rso', '#search', '#center_col', '[role="main"]', '#main'];
  const CONTAINER_WAIT_MS = 15000;
  const UNSAFE_SELECTOR = 'script, iframe, object, embed, link[rel="import"]';
  const AD_SELECTOR = [
    '[data-text-ad]',
    '[aria-label="Ads"]',
    '[aria-label="Sponsored"]',
    '[aria-label="Reklamlar"]',
    '[aria-label="Sponsorlu"]'
  ].join(',');

  // EN: Read the user's saved settings before touching Google results.
  // TR: Google sonuçlarına dokunmadan önce kullanıcının kayıtlı ayarlarını oku.
  chrome.storage.sync.get(
    { resultCount: DEFAULT_RESULT_COUNT, enabled: true },
    ({ resultCount, enabled }) => {
      console.info(LOG_PREFIX, 'Loaded. enabled =', enabled, ', resultCount =', resultCount);
      if (!enabled) return;

      const targetCount = normalizeResultCount(resultCount);

      whenDomIsReady(() => {
        applyResultCount(targetCount);
      });
    }
  );

  function normalizeResultCount(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return DEFAULT_RESULT_COUNT;
    return Math.min(MAX_RESULT_COUNT, Math.max(1, parsed));
  }

  function whenDomIsReady(callback) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', callback, { once: true });
      return;
    }

    callback();
  }

  // EN: Standard search gets extra pages; small limits only hide overflow.
  // TR: Standart aramada ek sayfalar yüklenir; küçük limitlerde fazlalık gizlenir.
  function applyResultCount(targetCount) {
    if (!isStandardSearchPage()) {
      console.info(LOG_PREFIX, 'Not a standard search page, skipping:', location.href);
      return;
    }

    // EN: Google may render the result list after DOMContentLoaded, so wait for it.
    // TR: Google sonuç listesini DOMContentLoaded'dan sonra çizebilir; bekle.
    waitForResultContainer(container => {
      if (!container) {
        console.warn(LOG_PREFIX, `Result container not found within ${CONTAINER_WAIT_MS / 1000}s (tried ${RESULT_CONTAINER_SELECTORS.join(', ')}).`);
        return;
      }

      console.info(LOG_PREFIX, 'Result container found:', container.id || container.tagName);

      if (targetCount <= GOOGLE_PAGE_SIZE) {
        hideResultsAfterLimit(container, targetCount);
        return;
      }

      loadPagesOnScroll(container, targetCount);
    });
  }

  function waitForResultContainer(callback) {
    const existing = findResultContainer(document);
    if (existing) {
      callback(existing);
      return;
    }

    const observer = new MutationObserver(() => {
      const found = findResultContainer(document);
      if (!found) return;
      window.clearTimeout(timer);
      observer.disconnect();
      callback(found);
    });
    const timer = window.setTimeout(() => {
      observer.disconnect();
      callback(null);
    }, CONTAINER_WAIT_MS);

    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  // EN: Skip images/news/videos because their layouts are not normal result lists.
  // TR: Görsel/haber/video aramalarını atla; düzenleri normal sonuç listesi değildir.
  function isStandardSearchPage() {
    const url = new URL(location.href);

    if (url.pathname !== '/search' || !url.searchParams.has('q')) {
      return false;
    }

    const vertical = url.searchParams.get('tbm');
    return !vertical || vertical === '';
  }

  function findResultContainer(doc) {
    for (const selector of RESULT_CONTAINER_SELECTORS) {
      const container = doc.querySelector(selector);
      if (container) return container;
    }

    return null;
  }

  // EN: Load one extra Google page each time the user scrolls near the bottom,
  //     instead of firing all requests at once (which Google rate-limits).
  // TR: Tüm istekleri bir anda atmak yerine (Google bunu sınırlar), kullanıcı sayfa
  //     sonuna yaklaştıkça her seferinde bir ek Google sayfası yükle.
  function loadPagesOnScroll(container, targetCount) {
    const list = findResultList(container);
    const currentUrl = new URL(location.href);
    const seenSignatures = collectResultSignatures(list);
    let visibleResultCount = Array.from(list.children).filter(isResultBlock).length;
    let nextStart = getStartOffset(currentUrl) + GOOGLE_PAGE_SIZE;
    let loading = false;

    console.info(LOG_PREFIX, `Visible results: ${visibleResultCount}, target: ${targetCount}.`);
    if (visibleResultCount >= targetCount) return;

    const sentinel = document.createElement('div');
    sentinel.setAttribute('data-gse-sentinel', 'true');
    sentinel.style.cssText = 'height:1px;width:100%;';
    list.insertAdjacentElement('afterend', sentinel);

    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadNext();
    }, { rootMargin: PRELOAD_MARGIN });

    function finish() {
      observer.disconnect();
      sentinel.remove();
    }

    async function loadNext() {
      if (loading) return;
      loading = true;

      console.info(LOG_PREFIX, `Loading start=${nextStart}…`);
      const blocks = await fetchResultBlocks(createPageUrl(currentUrl, nextStart));
      nextStart += GOOGLE_PAGE_SIZE;

      let appended = 0;
      for (const block of blocks) {
        if (visibleResultCount >= targetCount) break;

        const signature = getResultSignature(block);
        if (signature && seenSignatures.has(signature)) continue;

        sanitizeNode(block);
        const imported = document.importNode(block, true);
        imported.setAttribute('data-gse-appended', 'true');
        list.appendChild(imported);

        if (signature) seenSignatures.add(signature);
        appended += 1;
        visibleResultCount += 1;
      }

      loading = false;

      if (appended === 0 || visibleResultCount >= targetCount) {
        if (appended === 0) console.warn(LOG_PREFIX, 'No new results appended, stopping.');
        finish();
        return;
      }

      // EN: Re-arm the observer so it fires again if the sentinel is still in view.
      // TR: Sentinel hâlâ görünürdeyse tekrar tetiklenmesi için gözlemciyi yeniden kur.
      observer.unobserve(sentinel);
      observer.observe(sentinel);
    }

    observer.observe(sentinel);
  }

  function getStartOffset(url) {
    const start = Number.parseInt(url.searchParams.get('start') || '0', 10);
    return Number.isFinite(start) && start > 0 ? start : 0;
  }

  function createPageUrl(baseUrl, start) {
    const pageUrl = new URL(baseUrl.href);
    pageUrl.searchParams.delete('num');
    pageUrl.searchParams.set('start', String(start));
    return pageUrl;
  }

  // EN: Fetch the next Google result page with current cookies and parse it as inert HTML.
  // TR: Sonraki Google sonuç sayfasını mevcut çerezlerle al ve etkisiz HTML olarak ayrıştır.
  async function fetchResultBlocks(url) {
    let response;

    try {
      response = await fetch(url.toString(), {
        credentials: 'include',
        cache: 'no-store'
      });
    } catch (error) {
      console.warn(LOG_PREFIX, 'Fetch failed:', error);
      return [];
    }

    if (!response.ok || response.url.includes('/sorry/')) {
      console.warn(LOG_PREFIX, `Google blocked the request (HTTP ${response.status}, ${response.url}).`);
      return [];
    }

    const html = await response.text();
    const pageDoc = new DOMParser().parseFromString(html, 'text/html');
    const remoteContainer = findResultContainer(pageDoc);
    if (!remoteContainer) {
      console.warn(LOG_PREFIX, 'Result container (#rso/#search) not found in fetched page.');
      return [];
    }

    const blocks = Array.from(findResultList(remoteContainer).children).filter(isResultBlock);
    if (!blocks.length) {
      console.warn(LOG_PREFIX, 'No result blocks recognised in fetched page.');
    }
    return blocks;
  }

  // EN: Google sometimes wraps all results in a single div; descend until the real list.
  // TR: Google bazen tüm sonuçları tek bir div içine sarar; gerçek listeye kadar in.
  function findResultList(container) {
    let node = container;

    for (let depth = 0; depth < 5; depth += 1) {
      const children = Array.from(node.children).filter(child => child.querySelector('a[href]'));
      if (children.length !== 1) break;
      node = children[0];
    }

    return node;
  }

  function isResultBlock(block) {
    if (!(block instanceof Element)) return false;
    if (block.matches(AD_SELECTOR) || block.querySelector(AD_SELECTOR)) return false;
    return Boolean(block.querySelector('a[href]'));
  }

  // EN: For counts under 10, keep Google's page intact and hide extra blocks.
  // TR: 10 altındaki sayılarda Google sayfasını bozma, fazla blokları gizle.
  function hideResultsAfterLimit(container, limit) {
    const blocks = Array.from(findResultList(container).children).filter(isResultBlock);

    blocks.forEach((block, index) => {
      if (index >= limit) {
        block.hidden = true;
      }
    });
  }

  function collectResultSignatures(container) {
    return new Set(
      Array.from(container.children)
        .map(getResultSignature)
        .filter(Boolean)
    );
  }

  function getResultSignature(block) {
    const headingLink = block.querySelector('a[href] h3');
    const link = headingLink ? headingLink.closest('a[href]') : block.querySelector('a[href]');
    if (!link) return '';

    return normalizeHref(link.getAttribute('href') || link.href);
  }

  function normalizeHref(href) {
    try {
      const url = new URL(href, location.href);
      if (url.pathname === '/url' && url.searchParams.has('q')) {
        return url.searchParams.get('q') || url.href;
      }

      url.hash = '';
      return url.href;
    } catch {
      return href;
    }
  }

  // EN: Remove executable or duplicate-prone attributes before appending remote markup.
  // TR: Uzak işaretlemeyi eklemeden önce çalışabilir veya çakışan nitelikleri temizle.
  function sanitizeNode(root) {
    root.querySelectorAll(UNSAFE_SELECTOR).forEach(node => node.remove());
    root.querySelectorAll('*').forEach(node => {
      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        if (name === 'id' || name.startsWith('on')) {
          node.removeAttribute(attribute.name);
        }
      }
    });

    root.removeAttribute('id');
  }
})();
