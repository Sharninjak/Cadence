(() => {
  const localHost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!localHost || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('./sw.js', location.href), {
      scope: './',
      updateViaCache: 'none',
    }).catch(error => console.warn('[pwa] Service worker registration failed', error));
  }, { once: true });
})();
