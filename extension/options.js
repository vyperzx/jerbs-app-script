const ext = globalThis.browser ?? chrome;
const DEFAULT_SERVER = 'http://127.0.0.1:8787';

const $ = id => document.getElementById(id);
const status = (msg, ok) => {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ' + (ok ? 'ok' : 'error');
};

function serverUrl() {
  return ($('server-url').value || DEFAULT_SERVER).replace(/\/+$/, '');
}

async function health() {
  const res = await fetch(serverUrl() + '/health');
  if (!res.ok) throw new Error('server answered HTTP ' + res.status);
  return res.json();
}

document.addEventListener('DOMContentLoaded', async () => {
  const { serverUrl: saved } = await ext.storage.local.get({ serverUrl: DEFAULT_SERVER });
  $('server-url').value = saved || DEFAULT_SERVER;

  $('save').addEventListener('click', async () => {
    await ext.storage.local.set({ serverUrl: serverUrl() });
    status('Saved.', true);
  });

  $('test').addEventListener('click', async () => {
    try {
      const h = await health();
      status('Connected. Sheet: ' + h.sheet.name, true);
    } catch (e) {
      status('Not reachable. Is "npm run capture" running? (' + e.message + ')', false);
    }
  });

  $('open').addEventListener('click', async () => {
    try {
      const h = await health();
      await ext.tabs.create({ url: h.sheet.url });
    } catch (e) {
      status('Not reachable. Is "npm run capture" running?', false);
    }
  });
});