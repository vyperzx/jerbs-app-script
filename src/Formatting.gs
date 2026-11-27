/**
 * Formatting.gs — the job sheet's look and feel. Run "Format job sheet" from the
 * menu to re-apply it at any time; the header row is frozen and warning-protected
 * so the column titles stay put.
 */

/** Menu handler: applies the job-sheet format and confirms with a toast. */
function formatJobSheet() {
  const app = createApp_();
  applyJobSheetFormat_(app.jobs.sheet());
  app.progress.report('Job sheet formatted.', 5);
}

/**
 * Frozen, styled, warning-protected header plus readable columns, row banding
 * and a filter. Safe to run repeatedly.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 */
function applyJobSheetFormat_(sheet) {
  const headers = JOB_HEADERS;
  const columnCount = headers.length;

  // Keep the column titles permanent: write them if missing, freeze row 1.
  const headerRange = sheet.getRange(1, 1, 1, columnCount);
  const existing = headerRange.getValues()[0];
  if (!existing.some(value => String(value).trim() !== '')) {
    headerRange.setValues([headers]);
  }
  sheet.setFrozenRows(1);

  headerRange
    .setFontWeight('bold')
    .setFontSize(10)
    .setFontColor('#ffffff')
    .setBackground('#1f6feb')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setWrap(true);
  sheet.setRowHeight(1, 34);

  const widths = [135, 240, 110, 105, 180, 200, 460, 230, 100];
  widths.forEach((width, i) => sheet.setColumnWidth(i + 1, width));

  const rowCount = Math.max(sheet.getMaxRows() - 1, 1);
  const body = sheet.getRange(2, 1, rowCount, columnCount);
  body.setVerticalAlignment('top');
  [5, 6, 7, 8].forEach(column => sheet.getRange(2, column, rowCount, 1).setWrap(true)); // Company, Location, Description, Title

  // Row banding across the whole table (including future rows).
  sheet.getBandings().forEach(banding => banding.remove());
  const banded = sheet.getRange(1, 1, Math.max(sheet.getMaxRows(), 2), columnCount)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false);
  banded.setSecondRowColor('#eef4ff');

  // Header dropdowns / filter over the whole columns.
  const existingFilter = sheet.getFilter();
  if (existingFilter) existingFilter.remove();
  sheet.getRange(1, 1, Math.max(sheet.getMaxRows(), 2), columnCount).createFilter();

  // Warn (but don't block) on edits to the title row.
  sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(p => p.getDescription() === 'Job sheet column titles')
    .forEach(p => p.remove());
  headerRange.protect().setDescription('Job sheet column titles').setWarningOnly(true);
}
