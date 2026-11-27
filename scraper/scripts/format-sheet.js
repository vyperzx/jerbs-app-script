/**
 * format-sheet.js — applies the job sheet's look (frozen, styled, warning-
 * protected header; column widths; wrap; row banding; filter). Also tidies the
 * Companies and Scrape log headers. Safe to re-run.
 *
 *   npm run format:sheet
 *
 * The same look is available in the sheet from Job Matcher → Format job sheet.
 */

import { SheetsClient, sheetRef } from '../src/sheets.js';
import { JOB_HEADERS, MATCH_HEADERS, COMPANY_HEADERS, LOG_HEADERS } from '../src/repositories.js';

const client = new SheetsClient(process.env.SHEET_ID, process.env.GOOGLE_SERVICE_ACCOUNT_FILE);
const jobName = process.env.JOB_SHEET_NAME || 'Sheet1';

const HEADER_BG = { red: 0.122, green: 0.435, blue: 0.922 }; // #1f6feb
const WHITE = { red: 1, green: 1, blue: 1 };
const BAND2 = { red: 0.933, green: 0.957, blue: 1 }; // #eef4ff
const JOB_WIDTHS = [135, 240, 110, 105, 180, 200, 460, 230, 100];
const PROTECTION = 'Job sheet column titles';

function columnLetter(n) {
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

async function ensureHeader(title, headers) {
  const range = sheetRef(title) + '!A1:' + columnLetter(headers.length) + '1';
  const rows = await client.get(range);
  const first = rows[0] || [];
  if (!first.some(v => String(v).trim() !== '')) await client.update(range, [headers]);
}

function headerRequests(sheet, headers, widths) {
  const n = headers.length;
  return [
    { updateSheetProperties: { properties: { sheetId: sheet.sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
    {
      repeatCell: {
        range: { sheetId: sheet.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: n },
        cell: {
          userEnteredFormat: {
            backgroundColor: HEADER_BG,
            textFormat: { bold: true, foregroundColor: WHITE, fontSize: 10 },
            horizontalAlignment: 'CENTER',
            verticalAlignment: 'MIDDLE',
            wrapStrategy: 'WRAP',
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)',
      },
    },
    { updateDimensionProperties: { range: { sheetId: sheet.sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 34 }, fields: 'pixelSize' } },
    ...widths.map((w, i) => ({
      updateDimensionProperties: {
        range: { sheetId: sheet.sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 },
        properties: { pixelSize: w }, fields: 'pixelSize',
      },
    })),
  ];
}

const meta = await client.sheetMeta();
const byTitle = new Map(meta.map(s => [s.title, s]));
const job = byTitle.get(jobName);
if (!job) throw new Error('Tab "' + jobName + '" not found.');

await ensureHeader(jobName, JOB_HEADERS);

const requests = [];
// Idempotency: drop our old banding and header protection first.
job.bandedRangeIds.forEach(id => requests.push({ deleteBanding: { bandedRangeId: id } }));
job.protectedRanges.filter(p => p.description === PROTECTION)
  .forEach(p => requests.push({ deleteProtectedRange: { protectedRangeId: p.id } }));

const n = JOB_HEADERS.length;
const rows = Math.max(job.rowCount, 2);
requests.push(...headerRequests(job, JOB_HEADERS, JOB_WIDTHS));
// Body: top-aligned, with wrap on Company/Location/Description/Title.
requests.push({
  repeatCell: {
    range: { sheetId: job.sheetId, startRowIndex: 1, endRowIndex: rows, startColumnIndex: 0, endColumnIndex: n },
    cell: { userEnteredFormat: { verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat.verticalAlignment',
  },
});
requests.push({
  repeatCell: {
    range: { sheetId: job.sheetId, startRowIndex: 1, endRowIndex: rows, startColumnIndex: 4, endColumnIndex: 8 },
    cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy',
  },
});
// Row banding (header row excluded).
requests.push({
  addBanding: {
    bandedRange: {
      range: { sheetId: job.sheetId, startRowIndex: 0, endRowIndex: rows, startColumnIndex: 0, endColumnIndex: n },
      rowProperties: { firstBandColor: WHITE, secondBandColor: BAND2 },
    },
  },
});
// Header dropdowns.
requests.push({
  setBasicFilter: {
    filter: { range: { sheetId: job.sheetId, startRowIndex: 0, endRowIndex: rows, startColumnIndex: 0, endColumnIndex: n } },
  },
});
// Warn (but don't block) on edits to the title row.
requests.push({
  addProtectedRange: {
    protectedRange: {
      range: { sheetId: job.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: n },
      description: PROTECTION, warningOnly: true,
    },
  },
});

const companies = byTitle.get('Companies');
if (companies) {
  await ensureHeader('Companies', COMPANY_HEADERS);
  requests.push(...headerRequests(companies, COMPANY_HEADERS, [170, 300, 280, 220, 90]));
}
const scrapeLog = byTitle.get('Scrape log');
if (scrapeLog) {
  await ensureHeader('Scrape log', LOG_HEADERS);
  requests.push(...headerRequests(scrapeLog, LOG_HEADERS, [140, 200, 90, 90, 110, 80, 360]));
}

const matches = byTitle.get('Matches');
if (matches) {
  await ensureHeader('Matches', MATCH_HEADERS);
  requests.push(...headerRequests(matches, MATCH_HEADERS, [90, 170, 160, 80, 180, 110, 90, 360, 300, 300, 240, 300, 140, 100, 140]));
  requests.push({
    repeatCell: {
      range: { sheetId: matches.sheetId, startRowIndex: 1, endRowIndex: Math.max(matches.rowCount, 2), startColumnIndex: 0, endColumnIndex: MATCH_HEADERS.length },
      cell: { userEnteredFormat: { verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat.verticalAlignment',
    },
  });
}

await client.batchUpdate(requests);

const after = new Map((await client.sheetMeta()).map(s => [s.title, s]));
const j = after.get(jobName);
console.log('Formatted "' + jobName + '": frozen header, ' +
  j.bandedRangeIds.length + ' band, ' + (j.hasFilter ? 'filter on' : 'no filter') + ', ' +
  j.protectedRanges.filter(p => p.description === PROTECTION).length + ' protected header.');
