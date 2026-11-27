/**
 * sheets.js — minimal Google Sheets v4 client authenticated as a service account.
 * The spreadsheet must be shared (Editor) with the service account's email.
 */

import { GoogleAuth } from 'google-auth-library';

/** A1 sheet reference with quotes, e.g. 'My Jobs' */
export const sheetRef = name => "'" + String(name).replace(/'/g, "''") + "'";

export class SheetsClient {
  constructor(spreadsheetId, keyFile) {
    if (!spreadsheetId) throw new Error('SHEET_ID is not set in scraper/.env');
    this.id_ = spreadsheetId;
    this.auth_ = new GoogleAuth({ keyFile, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  }

  async sheetTitles() {
    const d = await this.call_('GET', '', undefined, { fields: 'sheets.properties.title' });
    return (d.sheets || []).map(s => s.properties.title);
  }

  /** @return {{sheetId:number, title:string}[]} */
  async sheetInfo() {
    const d = await this.call_('GET', '', undefined, { fields: 'sheets.properties(sheetId,title)' });
    return (d.sheets || []).map(s => ({ sheetId: s.properties.sheetId, title: s.properties.title }));
  }

  /** Delete whole rows (1-based row numbers) from a tab in one batch. */
  async deleteRows(title, rowNumbers) {
    const info = (await this.sheetInfo()).find(s => s.title === title);
    if (!info) throw new Error('Tab "' + title + '" not found.');
    const requests = [...new Set(rowNumbers)].sort((a, b) => b - a).map(n => ({
      deleteDimension: { range: { sheetId: info.sheetId, dimension: 'ROWS', startIndex: n - 1, endIndex: n } },
    }));
    if (!requests.length) return;
    await this.call_('POST', ':batchUpdate', { requests });
  }

  /** Run a spreadsheets.batchUpdate (formatting, banding, filters, protection…). */
  async batchUpdate(requests) {
    if (!requests.length) return;
    return this.call_('POST', ':batchUpdate', { requests });
  }

  /** Sheet ids plus the formatting bits we need to re-apply idempotently. */
  async sheetMeta() {
    const d = await this.call_('GET', '', undefined, {
      fields: 'sheets.properties(sheetId,title,index,gridProperties(rowCount)),sheets.bandedRanges(bandedRangeId),' +
        'sheets.protectedRanges(protectedRangeId,description),sheets.basicFilter',
    });
    return (d.sheets || []).map(s => ({
      sheetId: s.properties.sheetId,
      title: s.properties.title,
      index: s.properties.index,
      rowCount: (s.properties.gridProperties && s.properties.gridProperties.rowCount) || 1000,
      bandedRangeIds: (s.bandedRanges || []).map(b => b.bandedRangeId),
      protectedRanges: (s.protectedRanges || []).map(p => ({ id: p.protectedRangeId, description: p.description })),
      hasFilter: !!s.basicFilter,
    }));
  }

  async addSheet(title, headers) {
    await this.call_('POST', ':batchUpdate', { requests: [{ addSheet: { properties: { title } } }] });
    if (headers) await this.update(sheetRef(title) + '!A1', [headers]);
  }

  /** @return {string[][]} */
  async get(range) {
    const d = await this.call_('GET', '/values/' + encodeURIComponent(range));
    return d.values || [];
  }

  async update(range, rows) {
    await this.call_('PUT', '/values/' + encodeURIComponent(range), { values: rows }, { valueInputOption: 'RAW' });
  }

  async append(range, rows) {
    if (!rows.length) return;
    await this.call_('POST', '/values/' + encodeURIComponent(range) + ':append', { values: rows },
      { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
  }

  // ---- private

  async call_(method, path, data, params) {
    const client = await this.auth_.getClient();
    const res = await client.request({
      url: 'https://sheets.googleapis.com/v4/spreadsheets/' + this.id_ + path,
      method, data, params,
    });
    return res.data;
  }
}
