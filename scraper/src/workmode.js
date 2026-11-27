/**
 * workmode.js — infer On-site / Hybrid / Remote from job text.
 * Matches work-arrangement phrases only, so "Agile, Waterfall, Hybrid"
 * (a methodology) is not mistaken for a hybrid role.
 */

/** @param {string} text @return {'On-site'|'Hybrid'|'Remote'|''} */
export function inferWorkMode(text) {
  const t = String(text || '').toLowerCase();
  if (/\bhybrid\s+(work|working|arrangement|arrangements|role|position|schedule|model|setup)\b/.test(t) ||
      /\b(work|working|operate|operating)\s+(on\s+)?hybrid\b/.test(t)) return 'Hybrid';
  if (/\b(fully\s+remote|remote\s+(work|working|role|position)|work\s+from\s+home|wfh)\b/.test(t)) return 'Remote';
  if (/\b(on-?site\s+(position|role|work|working)|work\s+on-?site|report\s+to\s+(the\s+)?office|in-office|work\s+in\s+(the\s+)?office)\b/.test(t)) return 'On-site';
  return '';
}
