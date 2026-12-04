/**
 * Job Matcher for Google Sheets
 * ------------------------------------------------------------
 * Checks each captured job description against your resume with the LLM of
 * your choice (DeepSeek, OpenAI, OpenRouter or Anthropic) and writes a verdict
 * (Should apply / Stretch / Cannot apply) and summary into a "Matches" sheet.
 *
 * Files: Config.gs, Llm.gs, Repositories.gs, Matching.gs, Tailoring.gs, Code.gs, Sidebar.html
 *
 * Code.gs is the composition root: menu handlers and the functions the
 * sidebar calls. It wires the pieces together and holds no business logic.
 */

// ------------------------------------------------------------------ Composition root

/** @param {{report:function(string, number=)}=} progress defaults to toasts; triggers pass a logger */
function createApp_(progress) {
  const ss = SpreadsheetApp.getActive();
  const settings = new SettingsStore(
    PropertiesService.getUserProperties(),
    PropertiesService.getDocumentProperties());
  return {
    ss: ss,
    settings: settings,
    providers: createProviderRegistry_(),
    http: new UrlFetchHttpClient(),
    resume: new ResumeRepository(ss),
    jobs: new JobRepository(ss, settings),
    results: new MatchResultRepository(ss),
    stop: new StopFlag(PropertiesService.getDocumentProperties()),
    progress: progress || new ToastProgressReporter(ss),
  };
}

function createLlmClient_(app, providerId, apiKeyOverride) {
  const provider = app.providers.get(providerId);
  const key = (apiKeyOverride && apiKeyOverride.trim()) || app.settings.getApiKey(providerId);
  return { provider: provider, client: new LlmClient(provider, key, app.http) };
}

function createMatchingService_(app) {
  const providerId = app.settings.getProviderId();
  const { provider, client } = createLlmClient_(app, providerId);
  const model = app.settings.getModel(providerId) || provider.defaultModel;
  if (!model) throw new Error('No model chosen for ' + provider.label + '. Open Job Matcher > Settings and click "Load".');
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return new JobMatchingService({
    llm: client,
    prompts: new MatchPromptBuilder(today),
    parser: new MatchResultParser(),
    results: app.results,
    stop: app.stop,
    progress: app.progress,
    providerLabel: provider.label,
    model: model,
  });
}

function createTailoringService_(app, maxRuntimeMs) {
  const providerId = app.settings.getProviderId();
  const { provider, client } = createLlmClient_(app, providerId);
  const model = app.settings.getModel(providerId) || provider.defaultModel;
  if (!model) throw new Error('No model chosen for ' + provider.label + '. Open Job Matcher > Settings and click "Load".');
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return new ResumeTailoringService({
    llm: client,
    prompts: new TailorPromptBuilder(today),
    parser: new TailoredResumeParser(),
    docs: new ResumeDocRepository(),
    results: app.results,
    stop: app.stop,
    progress: app.progress,
    providerLabel: provider.label,
    model: model,
    maxRuntimeMs: maxRuntimeMs,
  });
}

/** Jobs with a successful verdict and a current sheet row. */
function tailoringEntries_(app, includeLinked) {
  const jobs = Object.create(null);
  app.jobs.findAll().forEach(job => { jobs[job.key] = job; });
  return app.results.tailoringCandidates([VERDICTS.shouldApply, VERDICTS.stretch], includeLinked)
    .filter(candidate => jobs[candidate.key])
    .map(candidate => ({
      key: candidate.key,
      job: jobs[candidate.key],
      tips: candidate.tips,
      link: candidate.link,
    }));
}

function runTailoring_(app, resume, maxRuntimeMs, includeLinked) {
  if (maxRuntimeMs <= 0) return { done: 0, failed: 0, remaining: 0 };
  const entries = tailoringEntries_(app, includeLinked);
  if (!entries.length) return { done: 0, failed: 0, remaining: 0 };
  return createTailoringService_(app, maxRuntimeMs).run(entries, resume);
}

function remainingRunMs_(startedAt) {
  return Math.max(0, SCRIPT_SAFE_RUNTIME_MS - (Date.now() - startedAt));
}

// ------------------------------------------------------------------ Menu

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Job Matcher')
    .addItem('Settings (AI provider, resume)…', 'showSettings')
    .addSeparator()
    .addItem('Analyze new jobs', 'analyzeNewJobs')
    .addItem('Analyze selected rows', 'analyzeSelectedRows')
    .addItem('Re-analyze all jobs', 'reanalyzeAllJobs')
    .addItem('Generate tailored resumes', 'tailorAnalyzedJobs')
    .addItem('Regenerate tailored resumes', 'regenerateTailoredResumes')
    .addItem('Stop current run', 'stopCurrentRun')
    .addSeparator()
    .addItem('Turn on hourly auto-analyze', 'enableAutoAnalyze')
    .addItem('Turn off auto-analyze', 'disableAutoAnalyze')
    .addSeparator()
    .addItem('Format job sheet', 'formatJobSheet')
    .addItem('Clear results', 'clearResults')
    .addToUi();
}

function showSettings() {
  SpreadsheetApp.getUi().showSidebar(
    HtmlService.createHtmlOutputFromFile('Sidebar').setTitle('Job Matcher settings'));
}

function analyzeNewJobs() {
  const app = createApp_();
  const seen = app.results.analyzedKeys();
  runMatching_(app, app.jobs.findAll().filter(j => !seen.has(j.key)), 'new');
}

function analyzeSelectedRows() {
  const app = createApp_();
  const sourceSheet = app.jobs.sheet();
  const active = app.ss.getActiveSheet();
  if (active.getName() !== sourceSheet.getName()) {
    SpreadsheetApp.getUi().alert('Select rows on your job sheet ("' + sourceSheet.getName() + '") first.');
    return;
  }
  const rows = [];
  const list = active.getActiveRangeList();
  (list ? list.getRanges() : [active.getActiveRange()]).forEach(r => {
    for (let i = 0; i < r.getNumRows(); i++) rows.push(r.getRow() + i);
  });
  runMatching_(app, app.jobs.findByRows(rows), 'selected');
}

function reanalyzeAllJobs() {
  const app = createApp_();
  const jobs = app.jobs.findAll();
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('Re-analyze all jobs?',
    'This sends all ' + jobs.length + ' jobs to the AI again and overwrites their results.',
    ui.ButtonSet.OK_CANCEL);
  if (answer === ui.Button.OK) runMatching_(app, jobs, 'all');
}

function clearResults() {
  const app = createApp_();
  app.results.clear();
  app.progress.report('Results cleared (tailored resume links kept).', 5);
}

/** Sidebar button and menu item: stops the run before its next batch. */
function stopCurrentRun() {
  const app = createApp_();
  app.stop.request();
  const msg = 'Stop requested. The batch already sent finishes, then it stops.';
  try { app.progress.report(msg, 10); } catch (e) { /* no UI in this context */ }
  return msg;
}

function tailorAnalyzedJobs() {
  const app = createApp_();
  app.stop.clear();
  const resume = app.resume.get();
  if (!resume.trim()) {
    SpreadsheetApp.getUi().alert('No resume saved yet. Open Job Matcher > Settings and paste it in.');
    return;
  }
  let result;
  try {
    result = runTailoring_(app, resume, SCRIPT_SAFE_RUNTIME_MS);
  } catch (e) {
    SpreadsheetApp.getUi().alert(e.message);
    return;
  }
  if (!result.done && !result.failed && !result.remaining) {
    app.progress.report('No analyzed jobs need a tailored resume.', 5);
    return;
  }
  let msg = result.done + ' resume(s) tailored';
  if (result.failed) msg += ', ' + result.failed + ' failed (see Tailored resume column)';
  if (result.stopped) msg += '. Stopped';
  if (result.remaining) msg += '. ' + result.remaining + ' left — run it again to continue.';
  app.progress.report(msg, 10);
  app.results.activate();
}

function regenerateTailoredResumes() {
  const app = createApp_();
  app.stop.clear();
  const resume = app.resume.get();
  if (!resume.trim()) {
    SpreadsheetApp.getUi().alert('No resume saved yet. Open Job Matcher > Settings and paste it in.');
    return;
  }
  const entries = tailoringEntries_(app, true);
  if (!entries.length) {
    app.progress.report('No analyzed jobs have a Should apply or Stretch verdict.', 5);
    return;
  }
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('Regenerate tailored resumes?',
    'This re-runs tailoring for ' + entries.length + ' job(s). Old Docs are moved to the trash and replaced with new ones; missing ones are created.',
    ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;

  let result;
  try {
    result = runTailoring_(app, resume, SCRIPT_SAFE_RUNTIME_MS, true);
  } catch (e) {
    ui.alert(e.message);
    return;
  }
  let msg = result.done + ' resume(s) regenerated';
  if (result.failed) msg += ', ' + result.failed + ' failed (see Tailored resume column)';
  if (result.stopped) msg += '. Stopped';
  if (result.remaining) msg += '. ' + result.remaining + ' left — run it again to continue.';
  app.progress.report(msg, 10);
  app.results.activate();
}

function runMatching_(app, jobs, label) {
  app.stop.clear();
  const startedAt = Date.now();
  const resume = app.resume.get();
  if (!resume.trim()) {
    SpreadsheetApp.getUi().alert('No resume saved yet. Open Job Matcher > Settings and paste it in.');
    return;
  }
  if (!jobs.length) {
    app.progress.report('No ' + label + ' jobs to analyze.', 5);
    return;
  }
  let service;
  try {
    service = createMatchingService_(app);
  } catch (e) {
    SpreadsheetApp.getUi().alert(e.message);
    return;
  }
  const s = service.run(jobs, resume);

  let tailored = { done: 0, failed: 0, remaining: 0, stopped: false };
  const left = remainingRunMs_(startedAt);
  if (s.done && !s.stopped && left > 30000 && !app.stop.requested()) {
    try {
      tailored = runTailoring_(app, resume, left);
    } catch (e) {
      console.warn('Resume tailoring skipped: ' + e.message);
    }
  }

  let msg = s.done + ' analyzed';
  if (s.failed) msg += ', ' + s.failed + ' failed (see Summary column)';
  if (s.stopped) msg += '. Stopped';
  if (tailored.done || tailored.failed) {
    msg += '. ' + tailored.done + ' resume(s) tailored';
    if (tailored.failed) msg += ', ' + tailored.failed + ' failed';
    if (tailored.stopped) msg += ', stopped';
    if (tailored.remaining) msg += ', ' + tailored.remaining + ' left';
  }
  if (s.remaining) msg += '. ' + s.remaining + ' left — run "Analyze new jobs" again to continue.';
  app.progress.report(msg, 10);
  app.results.activate();
}

// ------------------------------------------------------------------ Scheduled matching

const AUTO_ANALYZE_HANDLER = 'analyzeNewJobsScheduled';

function enableAutoAnalyze() {
  removeAutoAnalyzeTriggers_();
  ScriptApp.newTrigger(AUTO_ANALYZE_HANDLER).timeBased().everyHours(1).create();
  SpreadsheetApp.getUi().alert('Auto-analyze is on. New jobs on the job sheet are analyzed every hour, ' +
    'and promising matches get a tailored resume Doc, using the provider and model saved in Settings.');
}

function disableAutoAnalyze() {
  const removed = removeAutoAnalyzeTriggers_();
  SpreadsheetApp.getUi().alert(removed ? 'Auto-analyze is off.' : 'Auto-analyze was not on.');
}

function removeAutoAnalyzeTriggers_() {
  const mine = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === AUTO_ANALYZE_HANDLER);
  mine.forEach(t => ScriptApp.deleteTrigger(t));
  return mine.length;
}

/** Time-driven trigger: no UI is available here, so problems go to the execution log. */
function analyzeNewJobsScheduled() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return; // the previous run is still going
  try {
    const startedAt = Date.now();
    const app = createApp_(new LogProgressReporter());
    app.stop.clear();
    const resume = app.resume.get();
    if (!resume.trim()) { console.warn('No resume saved; skipping.'); return; }
    const seen = app.results.analyzedKeys();
    const jobs = app.jobs.findAll().filter(j => !seen.has(j.key));
    let stopped = false;
    if (jobs.length) {
      const s = createMatchingService_(app).run(jobs, resume);
      stopped = !!s.stopped;
      console.log(s.done + ' analyzed, ' + s.failed + ' failed, ' + s.remaining + ' left for the next run.' +
        (stopped ? ' Stopped by user.' : ''));
    }
    const left = remainingRunMs_(startedAt);
    if (!stopped && left > 60000) {
      try {
        const t = runTailoring_(app, resume, left);
        if (t.done || t.failed || t.remaining) {
          console.log('Tailored ' + t.done + ' resume(s), ' + t.failed + ' failed, ' + t.remaining + ' left.');
        }
      } catch (e) {
        console.warn('Resume tailoring skipped: ' + e.message);
      }
    }
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------ Called from Sidebar.html

function getSettings() {
  const app = createApp_();
  const providers = app.providers.list().map(p => Object.assign(p, {
    hasKey: app.settings.hasApiKey(p.id),
    model: app.settings.getModel(p.id) || p.defaultModel,
  }));
  const sheetNames = app.jobs.candidateSheetNames();
  return {
    providers: providers,
    providerId: app.settings.getProviderId(),
    sheetNames: sheetNames,
    sourceSheet: app.settings.getSourceSheetName() || sheetNames[0] || '',
    resume: app.resume.get(),
  };
}

/** @param {{providerId:string, apiKey?:string, model?:string, sourceSheet?:string, resume?:string}} form */
function saveSettings(form) {
  const app = createApp_();
  app.providers.get(form.providerId); // validates the id
  app.settings.setProviderId(form.providerId);
  if (form.apiKey && form.apiKey.trim()) app.settings.setApiKey(form.providerId, form.apiKey.trim());
  if (form.model && form.model.trim()) app.settings.setModel(form.providerId, form.model.trim());
  if (form.sourceSheet) app.settings.setSourceSheetName(form.sourceSheet);
  if (typeof form.resume === 'string') app.resume.save(form.resume);
  return 'Saved.';
}

/** Tests the key and lists the models it can use. */
function listModels(providerId, apiKey) {
  const app = createApp_();
  return createLlmClient_(app, providerId, apiKey).client.listModels();
}
