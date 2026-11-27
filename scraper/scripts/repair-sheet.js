/**
 * repair-sheet.js — fills blank/broken columns in the job sheet and Matches
 * from the sources, and writes "None" for empty Dealbreakers.
 *
 *   npm run repair
 *
 * - JobStreet rows: re-read the GraphQL detail (description, location, company,
 *   title) and the search API (work arrangement).
 * - LinkedIn rows: re-read the public job posting (title, company, location).
 * - Matches: copy Company/Location/Work mode from the job sheet by job id.
 * Safe to re-run; only fills what is missing or broken.
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { HttpClient } from '../src/http.js';
import { SheetsClient, sheetRef } from '../src/sheets.js';
import { JobStreetSearch } from '../src/sources/jobstreet.js';
import { htmlToText, clean } from '../src/text.js';
import { inferWorkMode } from '../src/workmode.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(resolve(ROOT, 'config.json'), 'utf8'));
const jobName = process.env.JOB_SHEET_NAME || 'Sheet1';
const sheets = new SheetsClient(process.env.SHEET_ID,
  resolve(ROOT, process.env.GOOGLE_SERVICE_ACCOUNT_FILE || './service-account.json'));
const http = new HttpClient({ defaultGapMs: 800, gaps: { 'linkedin.com': 3000, 'jobstreet.com': 700 } });

const isBroken = (description, location, company) => {
  const d = String(description || '').trim();
  return d.length < 200 || d === String(location || '').trim() || d === String(company || '').trim();
};

// 1) JobStreet work arrangements, from the same searches the scraper runs.
const workModes = new Map();
if (config.jobstreet && config.jobstreet.enabled) {
  for (const s of config.jobstreet.searches || []) {
    try {
      const src = new JobStreetSearch(http, { maxPages: config.jobstreet.maxPages || 1, ...s });
      (await src.search()).forEach(j => workModes.set(String(j.jobId), j.workMode || ''));
    } catch (e) {
      console.log('search "' + s.keywords + '" failed: ' + e.message);
    }
  }
}
console.log('work arrangements known for ' + workModes.size + ' jobs');

// 2) Repair the job sheet.
const rows = await sheets.get(sheetRef(jobName) + '!A2:I');
let changed = 0;
for (let i = 0; i < rows.length; i++) {
  const r = rows[i];
  const row = i + 2;
  const url = String(r[1] || '');
  if (!/^https?:\/\//i.test(url)) continue;

  const jobId = String(r[2] || '').trim();
  let [workMode, company, location, description, title] =
    [String(r[3] || '').trim(), String(r[4] || '').trim(), String(r[5] || '').trim(), String(r[6] || ''), String(r[7] || '').trim()];
  const before = JSON.stringify([workMode, company, location, description.length, title]);
  const broken = isBroken(description, location, company);

  if (/jobstreet\.com/i.test(url)) {
    if (workModes.has(jobId)) workMode = workModes.get(jobId) || workMode;
    try {
      const d = await new JobStreetSearch(http, {}).detail({ jobId, url, title, company, location, workMode });
      company = d.company || company;
      location = d.location || location;
      title = d.title || title;
      if (broken && d.description && d.description.length > 50) description = d.description;
    } catch (e) {
      console.log('  row ' + row + ' (' + jobId + ') JobStreet detail failed: ' + e.message);
    }
  } else if (/linkedin\.com/i.test(url)) {
    try {
      const res = await http.request('https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/' + jobId);
      if (res.ok) {
        const $ = cheerio.load(await res.text());
        title = clean($('.top-card-layout__title').first().text()) || clean($('.topcard__title').first().text()) || title;
        company = clean($('.topcard__org-name-link').first().text()) || company;
        location = clean($('.topcard__flavor--bullet').first().text()) || location;
        const guestHtml = $('.show-more-less-html__markup').first().html() || '';
        if (guestHtml && broken) description = htmlToText(guestHtml);
      }
      // LinkedIn has no reliable work-arrangement field here; recompute conservatively from the text.
      workMode = inferWorkMode(description + ' ' + location);
    } catch (e) {
      console.log('  row ' + row + ' (' + jobId + ') LinkedIn fetch failed: ' + e.message);
    }
  }

  if (!workMode) workMode = inferWorkMode(description + ' ' + location);

  if (JSON.stringify([workMode, company, location, description.length, title]) !== before) {
    await sheets.update(sheetRef(jobName) + '!D' + row + ':H' + row, [[workMode, company, location, description, title]]);
    changed++;
    console.log('  row ' + row + ' (' + jobId + ') updated: workMode="' + workMode + '" company="' + company + '" location="' + location + '" title="' + title + '" descLen=' + description.length);
  }
}
console.log('job sheet: ' + changed + ' row(s) updated');

// 3) Copy Company/Location/Work mode into Matches and fill empty Dealbreakers.
const fresh = await sheets.get(sheetRef(jobName) + '!A2:I');
const byKey = new Map();
fresh.forEach(r => {
  const k = String(r[2] || '').trim();
  if (k) byKey.set(k, { company: String(r[4] || ''), location: String(r[5] || ''), workMode: String(r[3] || '') });
});

const matches = await sheets.get(sheetRef('Matches') + '!A2:O');
let mChanged = 0;
for (let i = 0; i < matches.length; i++) {
  const m = matches[i];
  const row = i + 2;
  const key = String(m[0] || '').trim();
  if (!key) continue;
  const info = byKey.get(key);
  const company = info ? info.company : String(m[1] || '');
  const location = info ? info.location : String(m[2] || '');
  const workMode = info ? info.workMode : String(m[3] || '');
  if (company !== String(m[1] || '') || location !== String(m[2] || '') || workMode !== String(m[3] || '')) {
    await sheets.update(sheetRef('Matches') + '!B' + row + ':D' + row, [[company, location, workMode]]);
    mChanged++;
  }
  if (!String(m[10] || '').trim()) {
    await sheets.update(sheetRef('Matches') + '!K' + row, [['None']]);
    mChanged++;
  }
}
console.log('matches: ' + mChanged + ' cell group(s) updated');
