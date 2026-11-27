// background.js — one click on the toolbar icon captures the job page.
// Reads the page, posts it to the local capture server, then shows a toast
// and a badge (OK / DUP / !).
import { showToast } from './toast.js';

const ext = globalThis.browser ?? chrome;
const DEFAULT_SERVER = 'http://127.0.0.1:8787';

function isJobPage(url) {
  const s = String(url || '').toLowerCase();
  return s.includes('linkedin.com/jobs/view') ||
    (s.includes('linkedin.com') && /[?&]currentJobId=/.test(s)) ||
    /jobstreet\.com\/[a-z-]*\/?job\/\d+/i.test(s);
}

async function serverUrl() {
  const { serverUrl } = await ext.storage.local.get({ serverUrl: DEFAULT_SERVER });
  return String(serverUrl || DEFAULT_SERVER).replace(/\/+$/, '');
}

function setBadge(text, color) {
  ext.action.setBadgeBackgroundColor({ color });
  ext.action.setBadgeText({ text });
  setTimeout(() => ext.action.setBadgeText({ text: '' }), 4000);
}

async function toast(tabId, message, kind) {
  try {
    await ext.scripting.executeScript({
      target: { tabId },
      func: showToast,
      args: [message, kind],
    });
  } catch (e) {
    // page may have navigated away; the badge still reflects the outcome
  }
}

ext.action.onClicked.addListener(async (tab) => {
  const tabId = tab && tab.id;
  try {
    if (tabId == null) return;
    if (!isJobPage(tab.url)) {
      await toast(tabId, 'Open a LinkedIn or JobStreet job description page first.', 'error');
      setBadge('!', '#c62828');
      return;
    }

    const [injected] = await ext.scripting.executeScript({
      target: { tabId },
      files: ['extract.js'],
    });
    const payload = injected && injected.result;
    if (!payload || !payload.jobId) {
      await toast(tabId, 'Could not read this job. Make sure the job description has loaded.', 'error');
      setBadge('!', '#c62828');
      return;
    }

    let res;
    try {
      res = await fetch(await serverUrl() + '/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      await toast(tabId, 'Capture server is not running. Start it with "npm run capture" in the scraper folder.', 'error');
      setBadge('!', '#c62828');
      return;
    }

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.status === 'added') {
      await toast(tabId, 'Saved: ' + (payload.title || data.title || 'Job'), 'ok');
      setBadge('OK', '#1a7f37');
    } else if (res.ok && data.status === 'duplicate') {
      await toast(tabId, 'Already in sheet: ' + (data.title || payload.title || 'Job'), 'dup');
      setBadge('DUP', '#bf8700');
    } else {
      await toast(tabId, data.error || 'Capture failed.', 'error');
      setBadge('!', '#c62828');
    }
  } catch (e) {
    if (tabId != null) await toast(tabId, 'Capture failed: ' + e.message, 'error');
    setBadge('!', '#c62828');
  }
});