/**
 * capture-server.js — local HTTP server the Sheet Capture extension posts to.
 *
 * Binds 127.0.0.1 only, accepts JSON from browser extensions, dedupes against
 * the sheet and appends new jobs. Logs to scraper/logs/capture.log.
 *
 *   npm run capture
 */

import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SheetsClient } from '../src/sheets.js';
import { JobSheet } from '../src/repositories.js';
import { CaptureService, CaptureError } from '../src/capture.js';
import { HttpClient } from '../src/http.js';
import { enrichLinkedIn } from '../src/enrich.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const PORT = Number(process.env.CAPTURE_PORT || 8787);
const MAX_BODY = 512 * 1024;
const LOG = resolve(ROOT, 'logs', 'capture.log');

function log(msg) {
  mkdirSync(dirname(LOG), { recursive: true });
  appendFileSync(LOG, new Date().toISOString() + ' ' + msg + '\n');
}

function json(res, status, body, extra = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...extra,
  });
  res.end(data);
}

/** Extensions only: reject web pages and other Origin headers. */
function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  if (!/^(chrome-extension|extension|moz-extension):\/\//i.test(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new CaptureError('Payload too large', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    throw new CaptureError('Invalid JSON body', 400);
  }
}

async function main() {
  if (!process.env.SHEET_ID) {
    throw new Error('SHEET_ID is not set in scraper/.env');
  }
  const keyFile = resolve(ROOT, process.env.GOOGLE_SERVICE_ACCOUNT_FILE || './service-account.json');
  if (!existsSync(keyFile)) {
    throw new Error('Service account key not found at ' + keyFile);
  }

  const jobSheetName = process.env.JOB_SHEET_NAME || 'Sheet1';
  const sheets = new SheetsClient(process.env.SHEET_ID, keyFile);
  const jobSheet = new JobSheet(sheets, jobSheetName);
  const known = await jobSheet.existingIdentities();
  const http = new HttpClient({ defaultGapMs: 800, gaps: { 'linkedin.com': 3000 } });
  const service = new CaptureService(jobSheet, known, {
    enrich: job => (job.source === 'LinkedIn' ? enrichLinkedIn(job, http) : job),
  });
  const sheetUrl = 'https://docs.google.com/spreadsheets/d/' + process.env.SHEET_ID;

  const server = createServer(async (req, res) => {
    const cors = corsHeaders(req);
    if (cors === null) {
      json(res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    const url = new URL(req.url, 'http://' + HOST);
    try {
      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
        json(res, 200, { ok: true, service: 'jerb-capture', sheet: { name: jobSheetName, url: sheetUrl } }, cors);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/capture') {
        const payload = await readJson(req);
        const result = await service.handle(payload);
        log('capture ' + result.status + ' ' + result.jobId +
          ' title="' + (result.title || '') + '"' +
          ' company="' + (result.company || '') + '"' +
          ' location="' + (result.location || '') + '"' +
          ' workMode="' + (result.workMode || '') + '"' +
          ' desc=' + (result.descriptionLength || 0));
        json(res, 200, { ok: true, ...result }, cors);
        return;
      }
      json(res, 404, { ok: false, error: 'Not found' }, cors);
    } catch (e) {
      if (e instanceof CaptureError) {
        log('rejected ' + e.message);
        json(res, e.status, { ok: false, error: e.message }, cors);
      } else {
        log('error ' + (e.stack || e.message));
        json(res, 500, { ok: false, error: 'Capture server error: ' + e.message }, cors);
      }
    }
  });

  server.on('error', e => {
    if (e.code === 'EADDRINUSE') {
      console.error('Port ' + PORT + ' is already in use. Is another capture server running?');
      process.exitCode = 1;
      return;
    }
    throw e;
  });

  server.listen(PORT, HOST, () => {
    const msg = 'Jerb capture server listening on http://' + HOST + ':' + PORT + ' (sheet "' + jobSheetName + '")';
    console.log(msg);
    log('started on http://' + HOST + ':' + PORT);
  });
}

main().catch(e => {
  console.error('Capture server failed to start: ' + (e.stack || e.message));
  process.exitCode = 1;
});
