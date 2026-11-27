/**
 * enrich.js — fills fields the extension could not read from a LinkedIn page,
 * using LinkedIn's public job-posting endpoint (the same one the scraper uses).
 * Only fetches when something is missing, so a complete capture makes no request.
 */

import * as cheerio from 'cheerio';
import { htmlToText, clean } from './text.js';

const GUEST = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/';

/**
 * @param {{jobId:string, title?:string, company?:string, location?:string, description?:string}} job
 * @param {import('./http.js').HttpClient} http
 */
export async function enrichLinkedIn(job, http) {
  if (!http || !job || !job.jobId) return job;
  if (job.title && job.company && job.location) return job;
  try {
    const res = await http.request(GUEST + encodeURIComponent(job.jobId));
    if (!res.ok) return job;
    const $ = cheerio.load(await res.text());
    const title = clean($('.top-card-layout__title').first().text()) || clean($('.topcard__title').first().text());
    const company = clean($('.topcard__org-name-link').first().text());
    const location = clean($('.topcard__flavor--bullet').first().text());
    const html = $('.show-more-less-html__markup').first().html() || '';
    return {
      ...job,
      title: job.title || title,
      company: job.company || company,
      location: job.location || location,
      description: (job.description && job.description.trim().length >= 50) ? job.description : (htmlToText(html) || job.description),
    };
  } catch (e) {
    return job;
  }
}
