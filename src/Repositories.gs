/**
 * Repositories.gs — everything that reads or writes storage.
 * Each class owns one store, so sheet layout changes stay in one place.
 */

/** API keys (private, per Google user) and per-spreadsheet settings. */
class SettingsStore {
  constructor(userProps, docProps) {
    this.user_ = userProps;
    this.doc_ = docProps;
  }
  getApiKey(providerId) { return this.user_.getProperty('API_KEY_' + providerId) || ''; }
  setApiKey(providerId, key) { this.user_.setProperty('API_KEY_' + providerId, key); }
  hasApiKey(providerId) { return !!this.getApiKey(providerId); }

  getProviderId() { return this.doc_.getProperty('PROVIDER') || 'deepseek'; }
  setProviderId(id) { this.doc_.setProperty('PROVIDER', id); }

  getModel(providerId) { return this.doc_.getProperty('MODEL_' + providerId) || ''; }
  setModel(providerId, model) { this.doc_.setProperty('MODEL_' + providerId, model); }

  getSourceSheetName() { return this.doc_.getProperty('SOURCE_SHEET') || ''; }
  setSourceSheetName(name) { this.doc_.setProperty('SOURCE_SHEET', name); }
}

/**
 * Cross-execution stop switch. The sidebar sets the flag; a long-running
 * analysis or tailoring loop reads it before each batch. Every run clears it
 * first, so pressing Stop when nothing is running has no effect.
 */
class StopFlag {
  constructor(properties) { this.props_ = properties; }
  request() { this.props_.setProperty(STOP_FLAG_PROPERTY, '1'); }
  clear() { this.props_.deleteProperty(STOP_FLAG_PROPERTY); }
  requested() { return this.props_.getProperty(STOP_FLAG_PROPERTY) === '1'; }
}

/** Resume text in a hidden sheet (properties are too small for a full resume). */
class ResumeRepository {
  constructor(spreadsheet) { this.ss_ = spreadsheet; }
  get() {
    const sh = this.ss_.getSheetByName(SHEET_NAMES.resume);
    return sh ? String(sh.getRange('A1').getValue() || '') : '';
  }
  save(text) {
    let sh = this.ss_.getSheetByName(SHEET_NAMES.resume);
    if (!sh) {
      sh = this.ss_.insertSheet(SHEET_NAMES.resume);
      sh.hideSheet();
    }
    sh.getRange('A1').setValue(text);
  }
}

/** Reads job postings from the sheet the capture extension writes to. */
class JobRepository {
  constructor(spreadsheet, settings) {
    this.ss_ = spreadsheet;
    this.settings_ = settings;
  }

  candidateSheetNames() {
    const reserved = [SHEET_NAMES.results, SHEET_NAMES.resume, SHEET_NAMES.companies, SHEET_NAMES.scrapeLog];
    return this.ss_.getSheets().map(s => s.getName()).filter(n => reserved.indexOf(n) < 0);
  }

  sheet() {
    const name = this.settings_.getSourceSheetName();
    const sh = (name && this.ss_.getSheetByName(name)) ||
      this.ss_.getSheetByName(this.candidateSheetNames()[0] || '');
    if (!sh) throw new Error('No job sheet found.');
    return sh;
  }

  /** @return {Job[]} valid job rows; skips test rows and blanks */
  findAll() {
    const sh = this.sheet();
    const last = sh.getLastRow();
    if (last < 1) return [];
    const c = JOB_COLUMNS;
    const width = Math.max(c.description, Math.min(c.source, sh.getMaxColumns()));
    return sh.getRange(1, 1, last, width).getValues()
      .map((r, i) => ({ r: r, row: i + 1 }))
      .filter(x => /^https?:\/\//i.test(String(x.r[c.url - 1] || '')) &&
                   String(x.r[c.description - 1] || '').trim().length >= 50)
      .map(x => {
        const jobId = String(x.r[c.jobId - 1] || '').trim();
        const url = String(x.r[c.url - 1]);
        return {
          row: x.row,
          key: jobId || url,
          jobId: jobId,
          url: url,
          workMode: String(x.r[c.workMode - 1] || ''),
          company: String(x.r[c.company - 1] || ''),
          location: String(x.r[c.location - 1] || ''),
          title: String(x.r[c.title - 1] || ''),
          description: String(x.r[c.description - 1]).trim().slice(0, MATCHING.maxJobDescriptionChars),
        };
      });
  }

  findByRows(rowNumbers) {
    const wanted = new Set(rowNumbers);
    return this.findAll().filter(j => wanted.has(j.row));
  }
}

/** The "Matches" sheet: one row per job, upserted by job key. */
class MatchResultRepository {
  constructor(spreadsheet) { this.ss_ = spreadsheet; }

  /** @return {Set<string>} keys of jobs that already have a non-error result */
  analyzedKeys() {
    const keys = new Set();
    this.rows_().forEach(r => { if (r.verdict !== VERDICTS.error) keys.add(r.key); });
    return keys;
  }

  /** @param {{job:Job, result:MatchResult, provider:string, model:string}[]} records */
  saveAll(records) {
    if (!records.length) return;
    const sh = this.ensureSheet_();
    const index = {};
    this.rows_().forEach(r => { index[r.key] = r.rowNumber; });
    let next = sh.getLastRow() + 1;
    records.forEach(rec => {
      const target = index[rec.job.key] || next++;
      index[rec.job.key] = target;
      const row = this.toRow_(rec); // match columns only; the Doc link column is preserved
      sh.getRange(target, 1, 1, row.length).setValues([row]);
    });
  }

  /**
   * Analyzed jobs that need a tailored resume.
   * @param {string[]} verdicts verdicts worth tailoring (Should apply / Stretch)
   * @param {boolean=} includeLinked include rows that already have a Doc URL
   * @return {{rowNumber:number, key:string, verdict:string, tips:string, link:string}[]}
   */
  tailoringCandidates(verdicts, includeLinked) {
    const sh = this.ensureSheet_();
    if (!sh || sh.getLastRow() < 2) return [];
    const wanted = new Set(verdicts);
    return sh.getRange(2, 1, sh.getLastRow() - 1, RESULT_HEADERS.length).getValues()
      .map((r, i) => ({
        rowNumber: i + 2,
        key: String(r[0] || r[4] || ''),
        verdict: String(r[5] || ''),
        tips: String(r[11] || ''),
        link: String(r[RESULT_LINK_COLUMN - 1] || ''),
      }))
      .filter(r => r.key && wanted.has(r.verdict) &&
        (includeLinked || !/^https?:\/\//i.test(r.link.trim())));
  }

  /** Stores a Doc URL, or a "Failed: …" note that the next run retries. */
  saveTailoredLink(key, value) {
    const sh = this.ensureSheet_();
    const target = this.rows_().find(r => r.key === key);
    if (!target) return false;
    const cell = sh.getRange(target.rowNumber, RESULT_LINK_COLUMN);
    if (/^https?:\/\//i.test(String(value))) {
      cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(value).setLinkUrl(value).build());
    } else {
      cell.setValue(value);
    }
    return true;
  }

  clear() {
    const sh = this.ss_.getSheetByName(SHEET_NAMES.results);
    if (sh && sh.getLastRow() > 1) {
      // Match columns only: keep the tailored-resume Doc links.
      sh.getRange(2, 1, sh.getLastRow() - 1, RESULT_LINK_COLUMN - 1).clearContent();
    }
  }

  activate() { this.ensureSheet_().activate(); }

  // ---- private

  rows_() {
    const sh = this.ss_.getSheetByName(SHEET_NAMES.results);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().map((r, i) => ({
      rowNumber: i + 2,
      key: String(r[0] || r[4] || ''),
      verdict: r[5],
    })).filter(r => r.key);
  }

  toRow_(rec) {
    const r = rec.result;
    const list = arr => (arr || []).map(s => '• ' + s).join('\n');
    const failed = !!r.error;
    return [
      rec.job.jobId, rec.job.company, rec.job.location, rec.job.workMode, rec.job.url,
      failed ? VERDICTS.error : r.verdict,
      failed ? '' : r.score,
      failed ? r.error : r.summary,
      failed ? '' : list(r.matched),
      failed ? '' : list(r.gaps),
      failed ? '' : (r.dealbreakers && r.dealbreakers.length ? list(r.dealbreakers) : 'None'),
      failed ? '' : list(r.tips),
      new Date(),
      rec.provider,
      rec.model,
    ];
  }

  ensureSheet_() {
    let sh = this.ss_.getSheetByName(SHEET_NAMES.results);
    if (!sh) {
      sh = this.ss_.insertSheet(SHEET_NAMES.results);
      sh.getRange(1, 1, 1, RESULT_HEADERS.length).setValues([RESULT_HEADERS.slice()])
        .setFontWeight('bold').setBackground('#f1f3f4');
      sh.setFrozenRows(1);
      [90, 170, 160, 80, 180, 110, 90, 360, 300, 300, 240, 300, 140, 100, 140, 260]
        .forEach((w, i) => sh.setColumnWidth(i + 1, w));
      sh.getRange('A2:P').setVerticalAlignment('top').setWrap(true);
      sh.getRange('E2:E').setWrap(false);
      const verdictRange = sh.getRange('F2:F');
      sh.setConditionalFormatRules([
        [VERDICTS.shouldApply, '#d9ead3', '#274e13'],
        [VERDICTS.stretch, '#fff2cc', '#7f6000'],
        [VERDICTS.cannotApply, '#f4cccc', '#990000'],
        [VERDICTS.error, '#efefef', '#666666'],
      ].map(([text, bg, fg]) => SpreadsheetApp.newConditionalFormatRule()
        .whenTextEqualTo(text).setBackground(bg).setFontColor(fg).setBold(true)
        .setRanges([verdictRange]).build()));
    }
    this.ensureLayout_(sh);
    return sh;
  }

  /** Adds the tailored-resume column to sheets created by older versions. */
  ensureLayout_(sh) {
    if (sh.getMaxColumns() < RESULT_HEADERS.length) {
      sh.insertColumnsAfter(sh.getMaxColumns(), RESULT_HEADERS.length - sh.getMaxColumns());
    }
    const header = sh.getRange(1, RESULT_LINK_COLUMN);
    if (!String(header.getValue() || '').trim()) {
      header.setValue(RESULT_HEADERS[RESULT_LINK_COLUMN - 1])
        .setFontWeight('bold').setBackground('#f1f3f4');
      sh.setColumnWidth(RESULT_LINK_COLUMN, 260);
    }
  }
}

/** Creates the Google Doc that holds one job's tailored resume. */
class ResumeDocRepository {
  /**
   * @param {string} title document name
   * @param {TailoredResume} data structured resume data
   * @return {string} the document URL
   */
  create(title, data) {
    const doc = DocumentApp.create(title);
    const url = doc.getUrl();
    try {
      this.write_(doc, data);
      doc.saveAndClose();
      return url;
    } catch (e) {
      try { doc.saveAndClose(); } catch (ignored) { /* already closed */ }
      this.trash(url);
      throw e;
    }
  }

  /**
   * Moves a previously generated Doc to the trash. Best effort: a failure is
   * logged, because the new Doc and link are already valid.
   * @param {string} url document URL
   */
  trash(url) {
    const id = ResumeDocRepository.docId_(url);
    if (!id) return;
    try {
      DriveApp.getFileById(id).setTrashed(true);
    } catch (e) {
      console.warn('Could not trash old tailored resume ' + url + ': ' + e.message);
    }
  }

  static docId_(url) {
    const match = String(url || '').match(/\/document\/d\/([A-Za-z0-9_-]+)/);
    return match ? match[1] : '';
  }

  write_(doc, data) {
    const body = doc.getBody();
    body.clear();
    body.setPageWidth(RESUME_TEMPLATE.pageWidth);
    body.setPageHeight(RESUME_TEMPLATE.pageHeight);
    body.setMarginTop(RESUME_TEMPLATE.margin.top);
    body.setMarginBottom(RESUME_TEMPLATE.margin.bottom);
    body.setMarginLeft(RESUME_TEMPLATE.margin.left);
    body.setMarginRight(RESUME_TEMPLATE.margin.right);

    this.header_(body, data);
    this.rule_(body);

    this.heading_(body, 'PROFILE');
    this.paragraph_(body, data.profile);

    if (data.education.length) {
      this.heading_(body, 'EDUCATION');
      this.rule_(body);
      this.education_(body, data.education);
      this.rule_(body);
    }

    this.heading_(body, 'PROJECTS');
    this.projects_(body);
    this.rule_(body);

    if (data.experience.length) {
      this.heading_(body, 'WORKING EXPERIENCES');
      this.experience_(body, data.experience);
      this.rule_(body);
    }

    if (data.leadership.length) {
      this.heading_(body, 'LEADERSHIP EXPERIENCES');
      this.dateRows_(body, data.leadership, 'title', true, true);
      this.rule_(body);
    }

    if (data.extracurricular.length) {
      this.heading_(body, 'EXTRACURRICULAR ACTIVITIES');
      this.dateRows_(body, data.extracurricular, 'activity', true, false);
    }

    if (data.awards.length) {
      this.heading_(body, 'AWARDS/ CERTIFICATIONS');
      this.rule_(body);
      this.dateRows_(body, data.awards, 'award', true, false);
      this.rule_(body);
    }

    this.languages_(body, data.languages);
    this.references_(body, data.references);
  }

  header_(body, data) {
    if (data.name) {
      ResumeDocRepository.style_(body.appendParagraph(data.name.toUpperCase()),
        RESUME_TEMPLATE.nameFontSize, true, false, DocumentApp.HorizontalAlignment.CENTER)
        .setSpacingAfter(0);
    }
    if (data.headline) {
      ResumeDocRepository.style_(body.appendParagraph(data.headline),
        RESUME_TEMPLATE.headlineFontSize, true, false, DocumentApp.HorizontalAlignment.CENTER)
        .setSpacingAfter(0);
    }
    const parts = [];
    if (data.location) parts.push(data.location);
    if (data.phone) parts.push('H/P: ' + data.phone);
    if (data.email) parts.push(data.email);
    if (data.linkedinLabel) parts.push('LinkedIn : ' + data.linkedinLabel);
    if (!parts.length) return;
    const p = ResumeDocRepository.style_(body.appendParagraph(parts.join(' | ')),
      RESUME_TEMPLATE.contactFontSize, false, false, DocumentApp.HorizontalAlignment.CENTER);
    p.setSpacingAfter(0);
    const text = p.editAsText();
    if (data.email) this.link_(text, data.email, 'mailto:' + data.email);
    if (data.linkedinLabel) this.link_(text, 'LinkedIn : ' + data.linkedinLabel, RESUME_TEMPLATE.linkedinUrl);
  }

  paragraph_(body, text) {
    if (!text) return;
    ResumeDocRepository.style_(body.appendParagraph(text), RESUME_TEMPLATE.bodyFontSize, false, false)
      .setSpacingBefore(0).setSpacingAfter(0);
  }

  education_(body, entries) {
    const table = body.appendTable();
    table.setBorderWidth(0);
    entries.forEach(entry => {
      const row = table.appendTableRow();
      const dateCell = row.appendTableCell();
      const detailCell = row.appendTableCell();
      const locationCell = row.appendTableCell();
      this.cellText_(dateCell, entry.dates, RESUME_TEMPLATE.bodyFontSize, false, false);
      const degree = detailCell.appendParagraph(entry.degree || '');
      ResumeDocRepository.style_(degree, RESUME_TEMPLATE.bodyFontSize, true, false)
        .setSpacingBefore(0).setSpacingAfter(0);
      if (entry.details.length) {
        const details = detailCell.appendParagraph(entry.details.join('        '));
        ResumeDocRepository.style_(details, RESUME_TEMPLATE.bodyFontSize, false, false)
          .setSpacingBefore(0).setSpacingAfter(0);
        const text = details.editAsText();
        let offset = 0;
        entry.details.forEach((detail, i) => {
          const colon = detail.indexOf(':');
          if (colon > 0) text.setBold(offset, offset + colon, true).setUnderline(offset, offset + colon, true);
          offset += detail.length + (i < entry.details.length - 1 ? 8 : 0);
        });
      }
      this.cellText_(locationCell, entry.location, RESUME_TEMPLATE.bodyFontSize, false, false,
        DocumentApp.HorizontalAlignment.RIGHT);
      [dateCell, detailCell, locationCell].forEach(cell =>
        cell.setPaddingTop(0).setPaddingBottom(2).setPaddingLeft(0).setPaddingRight(0));
    });
    this.widths_(table, [130, 330, 80]);
  }

  projects_(body) {
    const name = RESUME_TEMPLATE.portfolio.name;
    const url = RESUME_TEMPLATE.portfolio.url;
    const p = body.appendParagraph(name + ' | ' + url);
    ResumeDocRepository.style_(p, RESUME_TEMPLATE.bodyFontSize, false, false);
    p.setSpacingBefore(0).setSpacingAfter(0);
    const text = p.editAsText();
    text.setBold(0, name.length - 1, true);
    const start = name.length + 3;
    const end = start + url.length - 1;
    text.setForegroundColor(start, end, RESUME_TEMPLATE.linkColor);
    text.setUnderline(start, end, true);
    text.setLinkUrl(start, end, url);
    const bullet = body.appendListItem(RESUME_TEMPLATE.portfolio.description);
    ResumeDocRepository.style_(bullet, RESUME_TEMPLATE.bodyFontSize, false, false);
    bullet.setGlyphType(DocumentApp.GlyphType.BULLET)
      .setIndentStart(18).setIndentFirstLine(0)
      .setSpacingBefore(0).setSpacingAfter(0);
  }

  experience_(body, entries) {
    entries.forEach(entry => {
      const table = body.appendTable();
      table.setBorderWidth(0);
      const row = table.appendTableRow();
      const titleCell = row.appendTableCell();
      const dateCell = row.appendTableCell();
      const fullTitle = (entry.title || '') +
        (entry.company ? (entry.title ? ' | ' : '') + entry.company : '');
      const title = titleCell.appendParagraph(fullTitle);
      ResumeDocRepository.style_(title, RESUME_TEMPLATE.bodyFontSize, false, false)
        .setSpacingBefore(0).setSpacingAfter(0);
      const text = title.editAsText();
      if (entry.title) {
        text.setBold(0, entry.title.length - 1, true);
        text.setItalic(0, entry.title.length - 1, true);
      }
      if (entry.company) {
        const companyStart = entry.title ? entry.title.length + 3 : 0;
        text.setBold(companyStart, text.getText().length - 1, true);
      }
      this.cellText_(dateCell, entry.dates, RESUME_TEMPLATE.bodyFontSize, true, false,
        DocumentApp.HorizontalAlignment.RIGHT);
      [titleCell, dateCell].forEach(cell =>
        cell.setPaddingTop(0).setPaddingBottom(0).setPaddingLeft(0).setPaddingRight(0));
      this.widths_(table, [420, 120]);
      entry.bullets.forEach(bullet => {
        const p = body.appendListItem(bullet);
        ResumeDocRepository.style_(p, RESUME_TEMPLATE.bodyFontSize, false, false);
        p.setGlyphType(DocumentApp.GlyphType.BULLET)
          .setIndentStart(18).setIndentFirstLine(0)
          .setSpacingBefore(0).setSpacingAfter(0);
      });
    });
  }

  dateRows_(body, entries, field, bold, uppercase) {
    const table = body.appendTable();
    table.setBorderWidth(0);
    entries.forEach(entry => {
      const row = table.appendTableRow();
      const dateCell = row.appendTableCell();
      const textCell = row.appendTableCell();
      this.cellText_(dateCell, entry.dates, RESUME_TEMPLATE.bodyFontSize, false, false);
      const raw = String(entry[field] || '');
      const value = uppercase ? raw.toUpperCase() : raw;
      this.cellText_(textCell, value, RESUME_TEMPLATE.bodyFontSize, bold, false);
      [dateCell, textCell].forEach(cell =>
        cell.setPaddingTop(0).setPaddingBottom(1).setPaddingLeft(0).setPaddingRight(0));
    });
    this.widths_(table, [130, 410]);
  }

  languages_(body, entries) {
    if (!entries || !entries.length) return;
    const table = body.appendTable();
    table.setBorderWidth(0);
    const row = table.appendTableRow();
    const headingCell = row.appendTableCell();
    const itemsCell = row.appendTableCell();
    this.cellText_(headingCell, 'LANGUAGES SKILLS', RESUME_TEMPLATE.headingFontSize, true, false);
    const p = this.cellText_(itemsCell, '', RESUME_TEMPLATE.bodyFontSize, false, false);
    const text = p.editAsText();
    const gap = '        ';
    entries.forEach((entry, index) => {
      if (index) text.appendText(gap);
      const start = text.getText().length;
      const label = entry.language + (entry.level ? ' ' + entry.level : '');
      text.appendText(label);
      text.setBold(start, start + entry.language.length - 1, true);
    });
    [headingCell, itemsCell].forEach(cell =>
      cell.setPaddingTop(0).setPaddingBottom(0).setPaddingLeft(0).setPaddingRight(0));
    this.widths_(table, [110, 430]);
  }

  references_(body, entries) {
    if (!entries || !entries.length) return;
    this.heading_(body, 'REFERENCES');
    const table = body.appendTable();
    table.setBorderWidth(0);
    for (let i = 0; i < entries.length; i += 2) {
      const row = table.appendTableRow();
      const left = row.appendTableCell();
      const right = row.appendTableCell();
      this.reference_(left, entries[i]);
      if (entries[i + 1]) this.reference_(right, entries[i + 1]);
      [left, right].forEach(cell =>
        cell.setPaddingTop(0).setPaddingBottom(4).setPaddingLeft(0).setPaddingRight(8));
    }
    this.widths_(table, [270, 270]);
  }

  reference_(cell, entry) {
    this.cellText_(cell, entry.name, RESUME_TEMPLATE.bodyFontSize, true, false);
    if (entry.position) this.cellText_(cell, entry.position, RESUME_TEMPLATE.bodyFontSize, false, false);
    if (entry.email) {
      const p = this.cellText_(cell, 'Email: ' + entry.email, RESUME_TEMPLATE.bodyFontSize, false, false);
      this.link_(p.editAsText(), entry.email, 'mailto:' + entry.email);
    }
    if (entry.phone) this.cellText_(cell, 'H/P: ' + entry.phone, RESUME_TEMPLATE.bodyFontSize, false, false);
  }

  heading_(body, text) {
    const p = body.appendParagraph(text);
    ResumeDocRepository.style_(p, RESUME_TEMPLATE.headingFontSize, true, false);
    p.setSpacingBefore(RESUME_TEMPLATE.headingSpacingBefore)
      .setSpacingAfter(RESUME_TEMPLATE.headingSpacingAfter);
  }

  rule_(body) {
    body.appendHorizontalRule();
  }

  cellText_(cell, text, size, bold, italic, align) {
    const p = cell.appendParagraph(text == null ? '' : String(text));
    ResumeDocRepository.style_(p, size, bold, italic, align);
    p.setSpacingBefore(0).setSpacingAfter(0);
    return p;
  }

  widths_(table, widths) {
    widths.forEach((width, index) => table.setColumnWidth(index, width));
  }

  link_(text, needle, url) {
    const value = String(needle || '');
    if (!value || !url) return;
    const start = text.getText().indexOf(value);
    if (start < 0) return;
    const end = start + value.length - 1;
    text.setForegroundColor(start, end, RESUME_TEMPLATE.linkColor);
    text.setUnderline(start, end, true);
    text.setLinkUrl(start, end, url);
  }

  static style_(element, size, bold, italic, align) {
    const style = {};
    style[DocumentApp.Attribute.FONT_FAMILY] = RESUME_TEMPLATE.fontFamily;
    style[DocumentApp.Attribute.FONT_SIZE] = size;
    style[DocumentApp.Attribute.BOLD] = !!bold;
    style[DocumentApp.Attribute.ITALIC] = !!italic;
    style[DocumentApp.Attribute.LINE_SPACING] = RESUME_TEMPLATE.lineSpacing;
    element.setAttributes(style);
    element.setAlignment(align || DocumentApp.HorizontalAlignment.LEFT);
    return element;
  }
}
