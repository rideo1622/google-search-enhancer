'use strict';

const DEFAULT_PREFS = { enabled: true, resultCount: 100 };

window.addEventListener('DOMContentLoaded', () => {
  // EN: Pull popup text from Chrome locales. / TR: Popup metinlerini Chrome yerellerinden al.
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = chrome.i18n.getMessage(el.dataset.i18n) || el.textContent;
  });

  const toggle = document.getElementById('toggleEnabled');
  const resultInput = document.getElementById('resultCount');

  // EN: Load saved preferences once the popup opens. / TR: Popup açılınca kayıtlı tercihleri yükle.
  chrome.storage.sync.get(DEFAULT_PREFS, prefs => {
    toggle.checked = prefs.enabled;
    resultInput.value = clampResultCount(prefs.resultCount);
  });

  toggle.addEventListener('change', () => {
    chrome.storage.sync.set({ enabled: toggle.checked });
  });

  resultInput.addEventListener('change', () => {
    const validCount = clampResultCount(resultInput.value);
    resultInput.value = validCount;
    chrome.storage.sync.set({ resultCount: validCount });
  });
});

// EN: Keep the stored result count inside the supported 1-100 range.
// TR: Kaydedilen sonuç sayısını desteklenen 1-100 aralığında tut.
function clampResultCount(value) {
  const count = parseInt(value, 10);
  if (Number.isNaN(count)) return 100;
  return Math.min(Math.max(count, 1), 100);
}
