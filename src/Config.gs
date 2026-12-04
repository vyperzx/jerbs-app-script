/**
 * Config.gs — constants only. Change behaviour here without touching logic.
 */

/**
 * Column layout of the job sheet (1-based). Columns 1–9 are written by both the
 * Sheet Capture extension and the scraper.
 */
const JOB_COLUMNS = Object.freeze({
  capturedAt: 1,
  url: 2,
  jobId: 3,
  workMode: 4,
  company: 5,
  location: 6,
  description: 7,
  title: 8,
  source: 9,
});

/** Header labels for the job sheet, in JOB_COLUMNS order. */
const JOB_HEADERS = Object.freeze([
  'Captured at', 'URL', 'Job ID', 'Work mode', 'Company', 'Location', 'Description', 'Title', 'Source',
]);

const SHEET_NAMES = Object.freeze({
  results: 'Matches',
  resume: '_Resume', // hidden; holds the resume text in A1
  companies: 'Companies',    // careers pages for scraper/ to check
  scrapeLog: 'Scrape log',   // written by scraper/
});

const MATCHING = Object.freeze({
  parallelRequests: 5,          // jobs sent to the LLM at the same time
  maxRuntimeMs: 5 * 60 * 1000,  // stop before Apps Script's 6-minute limit
  maxJobDescriptionChars: 12000,
  maxOutputTokens: 1500,
  temperature: 0.2,
});

const TAILORING = Object.freeze({
  parallelRequests: 3,          // resumes written at the same time
  maxOutputTokens: 3000,
  temperature: 0.3,
});

/** Matches resume-template.docx: Calibri, letter page, tight margins, one page. */
const RESUME_TEMPLATE = Object.freeze({
  fontFamily: 'Calibri',
  linkColor: '#1155cc',
  pageWidth: 612,
  pageHeight: 792,
  margin: Object.freeze({ top: 16, bottom: 14, left: 36, right: 36 }),
  nameFontSize: 13,
  headlineFontSize: 13,
  contactFontSize: 12,
  headingFontSize: 11,
  bodyFontSize: 10,
  lineSpacing: 1,
  headingSpacingBefore: 4,
  headingSpacingAfter: 0,
  linkedinUrl: 'https://www.linkedin.com/in/adam-zahari',
  portfolio: Object.freeze({
    name: 'Personal Portfolio Website',
    url: 'https://adamzahari.dev',
    description: 'Built a responsive personal portfolio using React, JavaScript, HTML, and CSS.',
  }),
});

/** Apps Script allows 6 minutes; stop early enough to save and close cleanly. */
const SCRIPT_SAFE_RUNTIME_MS = 5 * 60 * 1000;

/** Document property set by the sidebar Stop button; long runs check it between batches. */
const STOP_FLAG_PROPERTY = 'STOP_CURRENT_RUN';

const RESULT_HEADERS = Object.freeze([
  'Job ID', 'Company', 'Location', 'Work mode', 'URL',
  'Verdict', 'Match score', 'Summary', 'Matched requirements',
  'Gaps', 'Dealbreakers', 'Resume tips', 'Analyzed at', 'Provider', 'Model',
  'Tailored resume',
]);

/** 1-based column in the Matches sheet that holds the tailored resume Doc URL. */
const RESULT_LINK_COLUMN = 16;

const VERDICTS = Object.freeze({
  shouldApply: 'Should apply',
  stretch: 'Stretch',
  cannotApply: 'Cannot apply',
  error: 'Error',
});
