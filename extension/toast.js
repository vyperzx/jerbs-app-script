// toast.js — a small self-contained toast shown in the page. Exported so the
// background worker can inject it via chrome.scripting.executeScript(func).
export function showToast(message, kind = 'ok') {
  const existing = document.getElementById('jerb-capture-toast');
  if (existing) existing.remove();

  const colors = { ok: '#1a7f37', dup: '#bf8700', error: '#c62828' };
  const el = document.createElement('div');
  el.id = 'jerb-capture-toast';
  el.textContent = message;
  el.style.cssText =
    'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:360px;' +
    'padding:12px 16px;border-radius:8px;font:14px/1.4 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;' +
    'color:#fff;background:' + (colors[kind] || colors.ok) + ';' +
    'box-shadow:0 4px 16px rgba(0,0,0,.3);transition:opacity .3s;opacity:0;';
  (document.body || document.documentElement).appendChild(el);

  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 350);
  }, 3000);
}
