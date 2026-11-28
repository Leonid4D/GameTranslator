/* =========================================================
   Язык страницы «Пользовательское соглашение»: RU / EN.
   Показ нужной редакции сделан в CSS по html[lang],
   здесь — переключатель, сохранение выбора и заголовок.
   Без JS страница открывается в русской редакции (html lang="ru").
   ========================================================= */
(function () {
  'use strict';

  const RU = 'ru';
  const EN = 'en';
  const root = document.documentElement;
  // Заголовки можно переопределить атрибутами data-title-ru / data-title-en
  // (страница Политики ПД использует тот же скрипт).
  const titles = {
    ru: root.getAttribute('data-title-ru') || 'Пользовательское соглашение — GameTranslator',
    en: root.getAttribute('data-title-en') || 'Terms of Service — GameTranslator'
  };

  function normalize(value) {
    return String(value || '').toLowerCase().slice(0, 2) === 'en' ? EN : RU;
  }

  function detectInitial() {
    const fromUrl = new URLSearchParams(location.search).get('lang');
    if (fromUrl) return normalize(fromUrl);

    let saved = null;
    try { saved = localStorage.getItem('uiLang'); } catch { /* приватный режим */ }
    // Проект русскоязычный: русский по умолчанию, любой другой язык — английский.
    if (saved) return saved === RU ? RU : EN;
    return RU;
  }

  function apply(lang, { persist }) {
    const next = normalize(lang);
    document.documentElement.lang = next;
    document.title = titles[next];

    document.querySelectorAll('[data-lang-btn]').forEach((btn) => {
      const active = btn.getAttribute('data-lang-btn') === next;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    if (persist) {
      try { localStorage.setItem('uiLang', next); } catch { /* приватный режим */ }
    }
  }

  document.querySelectorAll('[data-lang-btn]').forEach((btn) => {
    btn.addEventListener('click', () => apply(btn.getAttribute('data-lang-btn'), { persist: true }));
  });

  apply(detectInitial(), { persist: false });
})();
