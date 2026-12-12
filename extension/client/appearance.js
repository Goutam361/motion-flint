'use strict';

(function () {
  const key = 'quick-video-downloader.appearance';
  const root = document.documentElement;
  const choices = ['light', 'dark', 'premiere'];
  let selected = 'light';
  try {
    const saved = localStorage.getItem(key);
    if (choices.includes(saved)) selected = saved;
  } catch (_) {}

  function hostTheme() {
    try {
      const skin = JSON.parse(window.__adobe_cep__.getHostEnvironment()).appSkinInfo;
      const {red, green, blue} = (skin.panelBackgroundColorSRGB || skin.panelBackgroundColor).color;
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue >= 145 ? 'light' : 'dark';
    } catch (_) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  }
  function paint() {
    root.dataset.theme = selected === 'premiere' ? hostTheme() : selected;
  }
  paint();

  document.addEventListener('DOMContentLoaded', () => {
    const container = document.getElementById('appearance');
    const button = document.getElementById('themeButton');
    const menu = document.getElementById('themeMenu');
    const items = Array.from(menu.querySelectorAll('[data-choice]'));
    function updateSelection() {
      items.forEach(item => {
        item.setAttribute('aria-checked', String(item.dataset.choice === selected));
        item.tabIndex = -1;
      });
    }
    function close(returnFocus) {
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      if (returnFocus) button.focus();
    }
    function open() {
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      items[choices.indexOf(selected)].focus();
    }
    updateSelection();
    button.addEventListener('click', () => menu.hidden ? open() : close(true));
    button.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); open(); }
    });
    items.forEach(item => item.addEventListener('click', () => {
      selected = item.dataset.choice;
      paint();
      try { localStorage.setItem(key, selected); } catch (_) {}
      updateSelection();
      close(true);
    }));
    container.addEventListener('keydown', event => {
      if (menu.hidden) return;
      if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
      const index = items.indexOf(document.activeElement);
      const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index + items.length - 1) % items.length,
        Home: 0, End: items.length - 1 }[event.key];
      if (next !== undefined) { event.preventDefault(); items[next].focus(); }
    });
    document.addEventListener('pointerdown', event => {
      if (!menu.hidden && !container.contains(event.target)) close(false);
    });
    container.addEventListener('focusout', event => {
      if (!menu.hidden && !container.contains(event.relatedTarget)) close(false);
    });
    if (window.__adobe_cep__ && typeof window.__adobe_cep__.addEventListener === 'function') {
      new CSInterface().addEventListener(CSInterface.THEME_COLOR_CHANGED_EVENT, paint);
    }
  });
}());
