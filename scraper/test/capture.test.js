import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CaptureError,
  CaptureService,
  jobIdFromUrl,
  sourceFromUrl,
  canonicalJobUrl,
  composeDescription,
  normalizeCapture,
} from '../src/capture.js';
import { inferWorkMode } from '../src/workmode.js';
import { enrichLinkedIn } from '../src/enrich.js';

test('jobIdFromUrl reads LinkedIn, JobStreet and currentJobId', () => {
  assert.equal(jobIdFromUrl('https://www.linkedin.com/jobs/view/software-engineer-intern-4491269994/'), '4491269994');
  assert.equal(jobIdFromUrl('https://www.linkedin.com/jobs/view/4491269994'), '4491269994');
  assert.equal(jobIdFromUrl('https://www.linkedin.com/jobs/search/?currentJobId=1234567'), '1234567');
  assert.equal(jobIdFromUrl('https://my.jobstreet.com/job/96063139'), '96063139');
  assert.equal(jobIdFromUrl('https://www.jobstreet.com/my/job/96063139'), '96063139');
  assert.equal(jobIdFromUrl('https://example.com/foo'), '');
});

test('sourceFromUrl guesses the site', () => {
  assert.equal(sourceFromUrl('https://www.linkedin.com/jobs/view/1'), 'linkedin');
  assert.equal(sourceFromUrl('https://my.jobstreet.com/job/1'), 'jobstreet');
  assert.equal(sourceFromUrl('https://example.com'), '');
});

test('canonicalJobUrl is the shape the scraper stores', () => {
  assert.equal(canonicalJobUrl('linkedin', '4491269994'), 'https://www.linkedin.com/jobs/view/4491269994');
  assert.equal(canonicalJobUrl('jobstreet', '96063139'), 'https://my.jobstreet.com/job/96063139');
});

test('composeDescription prepends metadata, keeps body, dedupes profile', () => {
  const out = composeDescription({
    workType: 'Full time',
    salary: 'RM 3,000',
    classification: 'IT',
    criteria: ['Seniority level: Internship'],
    description: 'About the job\nWe build things.',
    companyProfile: 'About the job\nWe build things.',
  });
  assert.match(out, /^Work type: Full time/);
  assert.match(out, /Seniority level: Internship/);
  assert.ok(!out.includes('Company Description'), 'profile already in body should not repeat');
});

test('composeDescription appends profile when it is new', () => {
  const out = composeDescription({ description: 'We build things.', companyProfile: 'A great place to work.' });
  assert.match(out, /Company Description\nA great place to work\.$/);
});

test('normalizeCapture builds a LinkedIn row', () => {
  const job = normalizeCapture({
    source: 'linkedin',
    url: 'https://www.linkedin.com/jobs/view/software-engineer-intern-4491269994/',
    title: 'Software Engineer Intern',
    company: 'Acme',
    location: 'Kuala Lumpur',
    criteria: ['Seniority level: Internship'],
    descriptionHtml: '<div>About the job</div><p>Write code with us.</p>',
    companyProfileHtml: '<div>A great place to work.</div>',
  });
  assert.equal(job.source, 'LinkedIn');
  assert.equal(job.jobId, '4491269994');
  assert.equal(job.url, 'https://www.linkedin.com/jobs/view/4491269994');
  assert.equal(job.title, 'Software Engineer Intern');
  assert.equal(job.company, 'Acme');
  assert.equal(job.location, 'Kuala Lumpur');
  assert.match(job.description, /Seniority level: Internship/);
  assert.match(job.description, /Write code with us\./);
  assert.match(job.description, /Company Description\nA great place to work\.$/);
});

test('normalizeCapture infers source and id from the URL', () => {
  const job = normalizeCapture({
    url: 'https://my.jobstreet.com/job/96063139',
    workType: 'Full time',
    descriptionHtml: '<p>' + 'x'.repeat(60) + '</p>',
  });
  assert.equal(job.source, 'JobStreet');
  assert.equal(job.jobId, '96063139');
  assert.match(job.description, /^Work type: Full time/);
});

test('normalizeCapture rejects a page with no id', () => {
  assert.throws(() => normalizeCapture({ source: 'linkedin', url: 'https://www.linkedin.com/feed/', descriptionHtml: '<p>x</p>' }), CaptureError);
});

test('normalizeCapture rejects a too-short description', () => {
  assert.throws(() => normalizeCapture({
    source: 'linkedin',
    url: 'https://www.linkedin.com/jobs/view/4491269994',
    descriptionHtml: '<p>short</p>',
  }), /description/i);
});

test('normalizeCapture rejects an unsupported source', () => {
  assert.throws(() => normalizeCapture({ source: 'acme', url: 'https://example.com', descriptionHtml: '<p>x</p>' }), CaptureError);
});

test('CaptureService adds once then reports duplicate', async () => {
  const appended = [];
  const sheet = { append: async jobs => appended.push(...jobs) };
  const known = new Set();
  const svc = new CaptureService(sheet, known);

  const payload = {
    source: 'linkedin',
    url: 'https://www.linkedin.com/jobs/view/4491269994',
    title: 'SE Intern',
    descriptionHtml: '<p>' + 'y'.repeat(60) + '</p>',
  };

  const first = await svc.handle(payload);
  assert.equal(first.status, 'added');
  assert.equal(appended.length, 1);

  const second = await svc.handle(payload);
  assert.equal(second.status, 'duplicate');
  assert.equal(appended.length, 1, 'duplicate must not append');
});

test('CaptureService dedupes by id even when the URL shape differs', async () => {
  const appended = [];
  const sheet = { append: async jobs => appended.push(...jobs) };
  const known = new Set(['linkedin:4491269994']);
  const svc = new CaptureService(sheet, known);

  const res = await svc.handle({
    source: 'linkedin',
    url: 'https://www.linkedin.com/jobs/view/software-engineer-intern-4491269994/',
    descriptionHtml: '<p>' + 'z'.repeat(60) + '</p>',
  });
  assert.equal(res.status, 'duplicate');
  assert.equal(appended.length, 0);
});

test('inferWorkMode matches work-arrangement phrases only', () => {
  assert.equal(inferWorkMode('Willing to work on-site at Menara Allianz'), 'On-site');
  assert.equal(inferWorkMode('Hybrid work arrangements to balance office and home'), 'Hybrid');
  assert.equal(inferWorkMode('This is a fully remote role'), 'Remote');
  assert.equal(inferWorkMode('Agile, Waterfall, Hybrid methodologies'), '');
  assert.equal(inferWorkMode(''), '');
});

test('enrichLinkedIn fills a missing location from the public endpoint', async () => {
  const html = '<h1 class="top-card-layout__title">Software Intern</h1>' +
    '<a class="topcard__org-name-link">WORQ</a>' +
    '<span class="topcard__flavor topcard__flavor--bullet">Kuala Lumpur, Malaysia</span>';
  const fakeHttp = { request: async () => ({ ok: true, text: async () => html }) };
  const job = await enrichLinkedIn(
    { jobId: '4494331297', title: 'Software Intern', company: 'WORQ', location: '', description: 'x'.repeat(80) }, fakeHttp);
  assert.equal(job.location, 'Kuala Lumpur, Malaysia');
});

test('enrichLinkedIn skips the request when everything is present', async () => {
  let called = false;
  const fakeHttp = { request: async () => { called = true; return { ok: true, text: async () => '' }; } };
  const job = await enrichLinkedIn({ jobId: '1', title: 'T', company: 'C', location: 'L' }, fakeHttp);
  assert.equal(called, false);
  assert.equal(job.location, 'L');
});

test('CaptureService enriches and infers work mode', async () => {
  const appended = [];
  const sheet = { append: async jobs => appended.push(...jobs) };
  const svc = new CaptureService(sheet, new Set(), {
    enrich: async job => ({ ...job, location: job.location || 'Kuala Lumpur', description: 'Willing to work on-site. ' + job.description }),
  });
  const res = await svc.handle({
    source: 'linkedin',
    url: 'https://www.linkedin.com/jobs/view/1234567',
    descriptionHtml: '<p>' + 'y'.repeat(60) + '</p>',
  });
  assert.equal(res.status, 'added');
  assert.equal(appended[0].location, 'Kuala Lumpur');
  assert.equal(appended[0].workMode, 'On-site');
});
