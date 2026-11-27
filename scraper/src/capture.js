/**
 * capture.js — the server-side half of the Sheet Capture extension.
 *
 * The extension reads a job description page the user is looking at and POSTs
 * plain values here; this module normalises them into a job row, composes the
 * description, checks for duplicates and appends to the sheet.
 */

import { encodedHtmlToText, clean } from './text.js';
import { identitiesOf, canonicalUrl } from './identity.js';
import { inferWorkMode } from './workmode.js';

const MIN_DESCRIPTION_CHARS = 50; // same threshold the matcher uses to skip blank rows
const MAX_DESCRIPTION_CHARS = 20000; // match JOB_ROW in repositories.js

export const SOURCE_NAMES = { linkedin: 'LinkedIn', jobstreet: 'JobStreet' };

const LINKEDIN_ID = /linkedin\.com\/jobs\/view\/(?:[^/?#]*-)?(\d{6,})/i;
const LINKEDIN_ID_PARAM = /[?&]currentJobId=(\d{6,})/i;
const JOBSTREET_ID = /jobstreet\.com\/(?:[a-z-]+\/)?job\/(\d+)/i;

/** Error the capture server turns into a 4xx JSON response. */
export class CaptureError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'CaptureError';
    this.status = status;
  }
}

/** LinkedIn/JobStreet id embedded in a job URL, or ''. */
export function jobIdFromUrl(url) {
  const s = String(url || '');
  let m = s.match(JOBSTREET_ID);
  if (m) return m[1];
  m = s.match(LINKEDIN_ID) || s.match(LINKEDIN_ID_PARAM);
  if (m) return m[1];
  return '';
}

/** 'linkedin' / 'jobstreet' guessed from a URL host, or '' when unknown. */
export function sourceFromUrl(url) {
  const s = String(url || '').toLowerCase();
  if (s.includes('linkedin.com')) return 'linkedin';
  if (s.includes('jobstreet.com')) return 'jobstreet';
  return '';
}

/** The canonical job URL for a source and id — the shape the scraper already stores. */
export function canonicalJobUrl(source, jobId) {
  if (source === 'linkedin') return 'https://www.linkedin.com/jobs/view/' + jobId;
  if (source === 'jobstreet') return 'https://my.jobstreet.com/job/' + jobId;
  return '';
}

/**
 * Merge optional sections into one description, in the order the matcher
 * reads them: metadata/criteria, the body, then the company profile (unless
 * it already appears in the body).
 */
export function composeDescription(parts = {}) {
  const meta = [];
  if (parts.workType) meta.push('Work type: ' + clean(parts.workType));
  if (parts.salary) meta.push('Salary: ' + clean(parts.salary));
  if (parts.classification) meta.push('Classification: ' + clean(parts.classification));
  (parts.criteria || []).forEach(c => { const v = clean(c); if (v) meta.push(v); });

  const body = clean(parts.description);
  const profile = clean(parts.companyProfile);

  const blocks = [];
  if (meta.length) blocks.push(meta.join('\n'));
  if (body) blocks.push(body);
  if (profile && !body.includes(profile.slice(0, 80))) blocks.push('Company Description\n' + profile);

  return blocks.join('\n\n').slice(0, MAX_DESCRIPTION_CHARS).trim();
}

/**
 * Turn the extension's raw payload into a job row ready for JobSheet.append.
 * Throws CaptureError on anything the user should be told to fix.
 *
 * @param {{source?:string, url?:string, jobId?:string, title?:string, company?:string,
 *   location?:string, workMode?:string, workType?:string, salary?:string,
 *   classification?:string, criteria?:string[], descriptionHtml?:string,
 *   companyProfileHtml?:string}} payload
 * @return {{source:string, url:string, jobId:string, title:string, company:string,
 *   location:string, workMode:string, description:string}}
 */
export function normalizeCapture(payload = {}) {
  const source = (payload.source || sourceFromUrl(payload.url) || '').toLowerCase();
  if (!SOURCE_NAMES[source]) throw new CaptureError('Unsupported page. Capture a LinkedIn or JobStreet job description page.');

  const jobId = String(payload.jobId || jobIdFromUrl(payload.url) || '').trim();
  if (!jobId) throw new CaptureError('Could not find the job id in the page. Make sure you are on a job description page.');

  const description = composeDescription({
    workType: payload.workType,
    salary: payload.salary,
    classification: payload.classification,
    criteria: payload.criteria,
    description: encodedHtmlToText(payload.descriptionHtml),
    companyProfile: encodedHtmlToText(payload.companyProfileHtml),
  });
  if (description.length < MIN_DESCRIPTION_CHARS) {
    throw new CaptureError('No job description found. Expand the job description and try again.');
  }

  return {
    source: SOURCE_NAMES[source],
    url: canonicalJobUrl(source, jobId) || canonicalUrl(payload.url),
    jobId,
    title: clean(payload.title),
    company: clean(payload.company),
    location: clean(payload.location),
    workMode: clean(payload.workMode),
    description,
  };
}

/**
 * Appends one captured job unless it is already in the sheet. Appends are
 * serialised so two quick clicks of the same job can never add two rows.
 */
export class CaptureService {
  /**
   * @param {{append(jobs:Array):Promise<void>}} jobSheet the JobSheet to append to
   * @param {Set<string>} known identities already in the sheet; kept up to date as jobs are added
   * @param {{enrich?:(job:object)=>Promise<object>}} [opts] optional field enrichment (e.g. LinkedIn)
   */
  constructor(jobSheet, known, opts = {}) {
    this.jobSheet_ = jobSheet;
    this.known_ = known;
    this.enrich_ = opts.enrich || null;
    this.queue_ = Promise.resolve();
  }

  /** @return {Promise<{status:'added'|'duplicate', jobId:string, ...}>} */
  async handle(payload) {
    let job = normalizeCapture(payload);
    if (this.enrich_) {
      try { job = await this.enrich_(job); } catch (e) { /* keep the un-enriched job */ }
    }
    if (!job.workMode) job.workMode = inferWorkMode(job.description + ' ' + job.location);

    const ids = identitiesOf(job);
    const summary = status => ({
      status,
      jobId: job.jobId,
      title: job.title,
      company: job.company,
      location: job.location,
      workMode: job.workMode,
      url: job.url,
      descriptionLength: job.description.length,
    });
    if (ids.some(id => this.known_.has(id))) {
      return summary('duplicate');
    }
    this.queue_ = this.queue_.then(async () => {
      const again = identitiesOf(job).find(id => this.known_.has(id));
      if (again) return summary('duplicate');
      await this.jobSheet_.append([job]);
      ids.forEach(id => this.known_.add(id));
      return summary('added');
    });
    return this.queue_;
  }
}
