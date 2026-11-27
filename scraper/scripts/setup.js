/**
 * setup.js — create or adopt the Jerb Matcher spreadsheet, attach an Apps
 * Script project, prepare the tabs, and write scraper/.env.
 *
 *   npm run setup                 full setup
 *   npm run setup -- --dry-run    show what would happen
 *   npm run setup -- --new-sheet  always create a fresh sheet + script
 *   npm run setup -- --job-tab=Jobs
 *   npm run setup:url             print the spreadsheet URL only
 *
 * Uses the clasp login in ~/.clasprc.json (default scopes include drive.file
 * and script.projects) and scraper/service-account.json for Sheets access.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { COMPANY_HEADERS, JOB_HEADERS, LOG_HEADERS } from '../src/repositories.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(ROOT, '..');
const CLASP_FILE = join(REPO_ROOT, '.clasp.json');
const ENV_FILE = join(ROOT, '.env');
const SA_FILE = resolve(ROOT, process.env.GOOGLE_SERVICE_ACCOUNT_FILE || './service-account.json');

const APP_TITLE = 'Jerb Matcher';
const RESERVED_TABS = new Set(['Matches', '_Resume', 'Companies', 'Scrape log']);
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = name => {
  const hit = args.find(a => a.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : null;
};
const opts = {
  dryRun: flag('--dry-run'),
  urlOnly: flag('--url-only'),
  newSheet: flag('--new-sheet'),
  jobTab: option('--job-tab'),
};

const log = (...parts) => console.log(...parts);

function fail(message) {
  throw new Error(message);
}

function describeError(error) {
  const response = error && error.response;
  const status = (response && response.status) || (error && error.code) || '';
  const data = response && response.data;
  let message = (data && data.error && (data.error.message || data.error)) ||
    (data && data.error_description) || (error && error.message) || String(error);
  if (typeof message !== 'string') message = JSON.stringify(message);
  return { status, message };
}

function isAppsScriptApiDisabled(err) {
  return /Apps Script API/i.test(err.message || '') &&
    /(disabled|not been used|enable)/i.test(err.message || '');
}

async function request(client, options) {
  const headers = options.data
    ? Object.assign({ 'Content-Type': 'application/json' }, options.headers || {})
    : options.headers;
  const res = await client.request(Object.assign({}, options, { headers }));
  return res.data;
}

// ---------------------------------------------------------------- clasp auth

async function loadClaspAuth() {
  const file = join(homedir(), '.clasprc.json');
  if (!existsSync(file)) fail('Not logged in to clasp. Run: clasp login');

  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    fail('Could not read ' + file + ': ' + e.message);
  }

  const creds = raw.tokens && raw.tokens.default;
  if (!creds || (!creds.refresh_token && !creds.access_token)) {
    fail('No clasp credentials found. Run: clasp login');
  }
  if (!creds.client_id || !creds.client_secret) {
    fail('Unsupported clasp credential format. Run: clasp login');
  }

  const auth = new OAuth2Client(creds.client_id, creds.client_secret);
  auth.setCredentials(creds);

  if (creds.refresh_token) {
    try {
      const { credentials } = await auth.refreshAccessToken();
      auth.setCredentials(Object.assign({}, creds, credentials));
    } catch (e) {
      fail('Could not refresh the clasp login. Run: clasp login again.');
    }
  }
  return auth;
}

async function currentUser(auth) {
  const info = await request(auth, { url: 'https://www.googleapis.com/oauth2/v2/userinfo' });
  return info.email || info.name || 'your Google account';
}

// ---------------------------------------------------------------- clasp file

function readClaspConfig() {
  if (!existsSync(CLASP_FILE)) return {};
  return JSON.parse(readFileSync(CLASP_FILE, 'utf8'));
}

function writeClaspConfig(scriptId, parentId) {
  const config = readClaspConfig();
  const old = config.scriptId;
  config.scriptId = scriptId;
  config.parentId = parentId;
  if (!config.rootDir) config.rootDir = 'src';
  if (!config.scriptExtensions) config.scriptExtensions = ['.gs', '.js'];
  if (!config.htmlExtensions) config.htmlExtensions = ['.html'];
  writeFileSync(CLASP_FILE, JSON.stringify(config, null, 2) + '\n');
  return old;
}

function pushScript() {
  log('Pushing src/ to the new Apps Script project...');
  const result = spawnSync('clasp push --force', { cwd: REPO_ROOT, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    log('Warning: clasp push failed. Run "clasp push" manually after fixing the error above.');
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- Google APIs

async function getScriptProject(auth, scriptId) {
  return request(auth, {
    url: 'https://script.googleapis.com/v1/projects/' + encodeURIComponent(scriptId),
  });
}

async function createSpreadsheet(auth) {
  return request(auth, {
    url: 'https://www.googleapis.com/drive/v3/files',
    method: 'POST',
    params: { fields: 'id,name,webViewLink' },
    data: { name: APP_TITLE, mimeType: 'application/vnd.google-apps.spreadsheet' },
  });
}

async function createBoundScript(auth, parentId) {
  return request(auth, {
    url: 'https://script.googleapis.com/v1/projects',
    method: 'POST',
    data: { title: APP_TITLE, parentId },
  });
}

async function shareSheet(auth, sheetId, email) {
  try {
    return await request(auth, {
      url: 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(sheetId) + '/permissions',
      method: 'POST',
      params: { sendNotificationEmail: false, fields: 'id' },
      data: { type: 'user', role: 'writer', emailAddress: email },
    });
  } catch (e) {
    const err = describeError(e);
    if (err.status === 409 || /already exists/i.test(err.message)) return { existing: true };
    throw e;
  }
}

async function sheetsClient() {
  const auth = new GoogleAuth({ keyFile: SA_FILE, scopes: [SHEETS_SCOPE] });
  return auth.getClient();
}

async function getSheetMeta(client, sheetId) {
  return request(client, {
    url: 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sheetId),
    params: { fields: 'properties.title,sheets.properties(sheetId,title,index)' },
  });
}

async function batchUpdate(client, sheetId, requests) {
  return request(client, {
    url: 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sheetId) + ':batchUpdate',
    method: 'POST',
    data: { requests },
  });
}

async function getValues(client, sheetId, range) {
  const data = await request(client, {
    url: 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sheetId) +
      '/values/' + encodeURIComponent(range),
  });
  return data.values || [];
}

async function updateValues(client, sheetId, range, values) {
  return request(client, {
    url: 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sheetId) +
      '/values/' + encodeURIComponent(range),
    method: 'PUT',
    params: { valueInputOption: 'RAW' },
    data: { values },
  });
}

// ---------------------------------------------------------------- sheet prep

const sheetRef = title => "'" + String(title).replace(/'/g, "''") + "'";

function columnLetter(number) {
  let out = '';
  let n = number;
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function pickJobTab(meta, requested, isNew) {
  if (isNew) return requested || 'Jobs';
  const titles = (meta.sheets || []).map(s => s.properties.title);
  const candidates = titles.filter(t => !RESERVED_TABS.has(t));
  if (requested && candidates.indexOf(requested) >= 0) return requested;
  if (candidates.length) return candidates[0];
  return requested || 'Jobs';
}

async function ensureHeader(client, sheetId, title, headers) {
  const range = sheetRef(title) + '!A1:' + columnLetter(headers.length) + '1';
  const rows = await getValues(client, sheetId, range);
  const first = rows[0] || [];
  if (first.some(value => String(value).trim() !== '')) return;
  await updateValues(client, sheetId, range, [headers]);
}

async function formatHeader(client, sheetId, tabId) {
  await batchUpdate(client, sheetId, [
    {
      updateSheetProperties: {
        properties: { sheetId: tabId, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      },
    },
    {
      repeatCell: {
        range: { sheetId: tabId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: 'userEnteredFormat.textFormat.bold',
      },
    },
  ]);
}

async function prepareTabs(client, sheetId, meta, jobTab, isNew) {
  const sheets = meta.sheets || [];
  const byTitle = new Map(sheets.map(s => [s.properties.title, s.properties]));
  const requests = [];

  if (!byTitle.has(jobTab)) {
    if (isNew && sheets.length === 1 && sheets[0].properties.title === 'Sheet1') {
      requests.push({
        updateSheetProperties: {
          properties: { sheetId: sheets[0].properties.sheetId, title: jobTab },
          fields: 'title',
        },
      });
    } else {
      requests.push({ addSheet: { properties: { title: jobTab } } });
    }
  }
  ['Companies', 'Scrape log'].forEach(title => {
    if (!byTitle.has(title)) requests.push({ addSheet: { properties: { title } } });
  });
  if (requests.length) await batchUpdate(client, sheetId, requests);

  const fresh = await getSheetMeta(client, sheetId);
  const props = new Map((fresh.sheets || []).map(s => [s.properties.title, s.properties]));

  const tabs = [
    [jobTab, JOB_HEADERS],
    ['Companies', COMPANY_HEADERS],
    ['Scrape log', LOG_HEADERS],
  ];
  for (const [title, headers] of tabs) {
    const properties = props.get(title);
    if (!properties) continue;
    await ensureHeader(client, sheetId, title, headers);
    await formatHeader(client, sheetId, properties.sheetId);
  }
}

// ---------------------------------------------------------------- .env

function readEnvLines() {
  if (existsSync(ENV_FILE)) return readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  const example = join(ROOT, '.env.example');
  if (existsSync(example)) return readFileSync(example, 'utf8').split(/\r?\n/);
  return [];
}

function setEnvLine(lines, key, value) {
  const prefix = key + '=';
  let found = false;
  const next = lines.map(line => {
    if (line.startsWith(prefix)) {
      found = true;
      return prefix + value;
    }
    return line;
  });
  if (!found) next.push(prefix + value);
  return next;
}

function writeEnv(sheetId, jobTab) {
  let lines = readEnvLines();
  lines = setEnvLine(lines, 'SHEET_ID', sheetId);
  lines = setEnvLine(lines, 'JOB_SHEET_NAME', jobTab);
  if (!lines.some(line => line.startsWith('GOOGLE_SERVICE_ACCOUNT_FILE='))) {
    lines.push('GOOGLE_SERVICE_ACCOUNT_FILE=./service-account.json');
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  writeFileSync(ENV_FILE, lines.join('\n') + '\n');
}

function readServiceAccount() {
  let account;
  try {
    account = JSON.parse(readFileSync(SA_FILE, 'utf8'));
  } catch (e) {
    fail('Could not read ' + SA_FILE + ': ' + e.message);
  }
  if (!account.client_email) fail(SA_FILE + ' is missing client_email.');
  return account;
}

// ---------------------------------------------------------------- main

async function main() {
  if (opts.urlOnly && process.env.SHEET_ID) {
    log('https://docs.google.com/spreadsheets/d/' + process.env.SHEET_ID + '/edit');
    return;
  }

  const auth = await loadClaspAuth();
  let user;
  try {
    user = await currentUser(auth);
  } catch (e) {
    const err = describeError(e);
    fail('Could not use the clasp login (' + err.status + ' ' + err.message + '). Run: clasp login');
  }
  log('Signed in as ' + user + '.');

  const config = readClaspConfig();
  const existingScriptId = config.scriptId || null;
  let project = null;
  let projectError = null;

  if (existingScriptId) {
    try {
      project = await getScriptProject(auth, existingScriptId);
    } catch (e) {
      projectError = describeError(e);
    }
  }

  if (projectError && isAppsScriptApiDisabled(projectError)) {
    fail('The Apps Script API is disabled for your account. Enable it at ' +
      'https://script.google.com/home/usersettings, then run this again.');
  }

  let sheetId = project && project.parentId ? project.parentId : null;
  let scriptId = existingScriptId;
  let created = false;

  if (opts.urlOnly) {
    if (!sheetId) {
      fail('The Script ID in .clasp.json is not attached to a spreadsheet. ' +
        'Run "npm run setup" to create one.');
    }
    log('https://docs.google.com/spreadsheets/d/' + sheetId + '/edit');
    return;
  }

  if (!sheetId || opts.newSheet) {
    if (existingScriptId) {
      if (project) {
        if (project.parentId) {
          log('Existing project is bound to spreadsheet ' + project.parentId +
            '; creating a new one because --new-sheet was passed.');
        } else {
          log('Existing project "' + (project.title || existingScriptId) +
            '" is standalone; creating a bound replacement.');
        }
      } else {
        log('Existing Script ID ' + existingScriptId + ' is not usable (' +
          (projectError ? projectError.status + ' ' + projectError.message : 'not found') + ').');
      }
    }

    if (opts.dryRun) {
      log('Would create a new spreadsheet "' + APP_TITLE + '" and a bound Apps Script project.');
    } else {
      let file;
      let newProject;
      try {
        file = await createSpreadsheet(auth);
      } catch (e) {
        const err = describeError(e);
        fail('Could not create the spreadsheet (' + err.status + ' ' + err.message + '). ' +
          'If this says insufficient permission, run "clasp login" and retry.');
      }
      try {
        newProject = await createBoundScript(auth, file.id);
      } catch (e) {
        const err = describeError(e);
        if (isAppsScriptApiDisabled(err)) {
          fail('The Apps Script API is disabled for your account. Enable it at ' +
            'https://script.google.com/home/usersettings, then run this again.');
        }
        fail('Could not attach an Apps Script project (' + err.status + ' ' + err.message + ').');
      }

      sheetId = file.id;
      scriptId = newProject.scriptId;
      created = true;
      const old = writeClaspConfig(scriptId, sheetId);
      log('Created spreadsheet and bound Apps Script project' +
        (old ? ' (replaced Script ID ' + old + ')' : '') + '.');
      pushScript();
    }
  } else if (config.parentId !== sheetId) {
    if (opts.dryRun) {
      log('Would add parentId to .clasp.json.');
    } else {
      writeClaspConfig(existingScriptId, sheetId);
      log('Updated .clasp.json with parentId.');
    }
  }

  if (!sheetId) {
    if (existsSync(SA_FILE)) {
      log('Would share with ' + readServiceAccount().client_email + ' and prepare tabs.');
    } else {
      log('Service account key not found; would skip sharing and tabs.');
    }
    log('Would write SHEET_ID and JOB_SHEET_NAME to ' + ENV_FILE + '.');
    return;
  }

  const sheetUrl = 'https://docs.google.com/spreadsheets/d/' + sheetId + '/edit';
  log('Spreadsheet: ' + sheetUrl);
  if (scriptId) log('Script: https://script.google.com/d/' + scriptId + '/edit');

  const fallbackTab = opts.jobTab || (created ? 'Jobs' : (process.env.JOB_SHEET_NAME || 'Sheet1'));

  if (!existsSync(SA_FILE)) {
    if (!opts.dryRun) {
      writeEnv(sheetId, fallbackTab);
      log('Updated ' + ENV_FILE + ' (SHEET_ID, JOB_SHEET_NAME=' + fallbackTab + ').');
    }
    log('');
    log('Service account key not found at ' + SA_FILE + '.');
    log('Create it (Google Cloud -> enable Google Sheets API -> service account -> JSON key),');
    log('then re-run "npm run setup". The spreadsheet URL above is ready to use.');
    return;
  }

  const serviceAccount = readServiceAccount();
  log('Service account: ' + serviceAccount.client_email);

  if (opts.dryRun) {
    log('Would share the sheet with ' + serviceAccount.client_email + ' as Editor.');
    log('Would prepare tabs: job sheet, Companies, Scrape log.');
    log('Would write SHEET_ID and JOB_SHEET_NAME to ' + ENV_FILE + '.');
    return;
  }

  let shared = false;
  try {
    await shareSheet(auth, sheetId, serviceAccount.client_email);
    shared = true;
    log('Shared the sheet with the service account.');
  } catch (e) {
    const err = describeError(e);
    log('Could not share automatically (' + err.status + ' ' + err.message + ').');
    log('Open the sheet -> Share -> add ' + serviceAccount.client_email +
      ' as Editor, then re-run "npm run setup".');
  }

  if (!shared) {
    writeEnv(sheetId, fallbackTab);
    log('Updated ' + ENV_FILE + ' with SHEET_ID and JOB_SHEET_NAME=' + fallbackTab + '.');
    log('Spreadsheet: ' + sheetUrl);
    return;
  }

  try {
    const client = await sheetsClient();
    const meta = await getSheetMeta(client, sheetId);
    const requestedTab = opts.jobTab || (created ? null : process.env.JOB_SHEET_NAME);
    const jobTab = pickJobTab(meta, requestedTab, created);
    await prepareTabs(client, sheetId, meta, jobTab, created);
    writeEnv(sheetId, jobTab);

    log('Prepared tabs: ' + jobTab + ', Companies, Scrape log.');
    log('Updated ' + ENV_FILE + ' (SHEET_ID, JOB_SHEET_NAME=' + jobTab + ').');
    log('');
    log('Setup complete.');
    log('Spreadsheet: ' + sheetUrl);
    log('Job tab: ' + jobTab);
    if (created) {
      log('Apps Script code was pushed to the new project.');
    } else {
      log('Next: run "clasp pull" to a temp folder, compare with src/, then "clasp push".');
    }
    log('Then open the sheet -> Job Matcher -> Settings, and turn on hourly auto-analyze.');
  } catch (e) {
    const err = describeError(e);
    writeEnv(sheetId, fallbackTab);
    log('The service account could not open the sheet (' + err.status + ' ' + err.message + ').');
    if (/has not been used|disabled/i.test(err.message) && /Sheets API/i.test(err.message)) {
      log("Enable the Google Sheets API in the service account's Google Cloud project, " +
        'then re-run "npm run setup".');
    } else {
      log('Share the sheet with ' + serviceAccount.client_email +
        ' as Editor, then re-run "npm run setup".');
    }
    log('Updated ' + ENV_FILE + ' with SHEET_ID and JOB_SHEET_NAME=' + fallbackTab + '.');
    log('Spreadsheet: ' + sheetUrl);
  }
}

main().catch(error => {
  console.error('\nSetup failed: ' + (error.message || error));
  process.exitCode = 1;
});
