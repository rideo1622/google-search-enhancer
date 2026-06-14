'use strict';

(() => {
  const DEFAULT_RESULT_COUNT = 100;
  const MAX_RESULT_COUNT = 100;
  const GOOGLE_PAGE_SIZE = 10;
  const REQUEST_DELAY_MS = 350;
  const RESULT_CONTAINER_SELECTORS = ['#rso', '#search'];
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
      if (!enabled) return;

      const targetCount = normalizeResultCount(resultCount);

      whenDomIsReady(() => {
        void applyResultCount(targetCount);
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
  async function applyResultCount(targetCount) {
    if (!isStandardSearchPage()) return;

    const container = findResultContainer(document);
    if (!container) return;

    if (targetCount <= GOOGLE_PAGE_SIZE) {
      hideResultsAfterLimit(container, targetCount);
      return;
    }

    await appendAdditionalPages(container, targetCount);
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

  async function appendAdditionalPages(container, targetCount) {
    const currentUrl = new URL(location.href);
    const firstStart = getStartOffset(currentUrl) + GOOGLE_PAGE_SIZE;
    const pageCount = Math.ceil((targetCount - GOOGLE_PAGE_SIZE) / GOOGLE_PAGE_SIZE);
    const seenSignatures = collectResultSignatures(container);
    let visibleResultCount = Array.from(container.children).filter(isResultBlock).length;

    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      if (visibleResultCount >= targetCount) break;

      if (pageIndex > 0) {
        await delay(REQUEST_DELAY_MS);
      }

      const nextStart = firstStart + (pageIndex * GOOGLE_PAGE_SIZE);
      const pageUrl = createPageUrl(currentUrl, nextStart);
      const blocks = await fetchResultBlocks(pageUrl);

      if (!blocks.length) break;

      let appendedOnThisPage = 0;
      for (const block of blocks) {
        if (visibleResultCount >= targetCount) break;

        const signature = getResultSignature(block);
        if (signature && seenSignatures.has(signature)) continue;

        sanitizeNode(block);
        const imported = document.importNode(block, true);
        imported.setAttribute('data-gse-appended', 'true');
        container.appendChild(imported);

        if (signature) seenSignatures.add(signature);
        appendedOnThisPage += 1;
        visibleResultCount += 1;
      }

      if (appendedOnThisPage === 0) break;
    }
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
    } catch {
      return [];
    }

    if (!response.ok) return [];

    const html = await response.text();
    const pageDoc = new DOMParser().parseFromString(html, 'text/html');
    const remoteContainer = findResultContainer(pageDoc);
    if (!remoteContainer) return [];

    return Array.from(remoteContainer.children).filter(isResultBlock);
  }

  function delay(ms) {
    return new Promise(resolve => {
      window.setTimeout(resolve, ms);
    });
  }

  function isResultBlock(block) {
    if (!(block instanceof Element)) return false;
    if (block.matches(AD_SELECTOR) || block.querySelector(AD_SELECTOR)) return false;
    return Boolean(block.querySelector('a[href]'));
  }

  // EN: For counts under 10, keep Google's page intact and hide extra blocks.
  // TR: 10 altındaki sayılarda Google sayfasını bozma, fazla blokları gizle.
  function hideResultsAfterLimit(container, limit) {
    const blocks = Array.from(container.children).filter(isResultBlock);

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
