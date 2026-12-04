# How Jerb Matcher works

Jerb Matcher has two halves that never talk to each other directly. They share one Google Sheet.

| Half | Where it runs | Job |
|---|---|---|
| **Scraper** (`scraper/`) | Your computer, on a schedule | Finds internship postings and adds them as rows to the job sheet |
| **Matcher** (`src/`, Apps Script) | Google's servers, hourly | Sends each new row plus your resume to an LLM, writes a verdict to **Matches**, and creates a tailored resume Doc for promising jobs |

Because the sheet sits in the middle, either half can fail or be switched off without breaking the other.
Jobs you capture by hand with the browser extension go into the same sheet and are treated the same way.

```
                          ┌──────────────────── Google Sheet ─────────────────────┐
 Browser extension ─────▶ │  Job sheet tab   (one row per job)                    │
   (manual capture)       │                                                       │
                          │  Companies tab   (careers pages you want checked)     │
 Scraper (scheduled) ───▶ │  Scrape log tab  (one row per source per run)         │
   08:00 12:00 …          │                                                       │
                          │  Matches tab     (verdict per job)  ◀── Matcher       │
                          │  _Resume (hidden)                         (hourly)     │
                          └───────────────────────────────────────────────────────┘
```

---

## 1. The scraper

### When it runs

Only when you run it: `cd scraper && npm run scrape`, or `npm run scrape:dry` to see what it would add without
writing anything.

A schedule is optional. `npm run schedule:install:win` registers a Windows Task Scheduler job;
`npm run schedule:install` registers a macOS launchd job
(`~/Library/LaunchAgents/com.jerbmatcher.scraper.plist`). Both run at 08:00, 12:00, 16:00 and 20:00.
If the computer is asleep at one of those times, the run happens once it wakes. Output goes to
`scraper/logs/scrape.log`. `npm run schedule:remove:win` or `npm run schedule:remove` turns it off again.

### What one run does

```
 1. Load settings        config.json (searches, filters)  +  .env (sheet ID, keys)
 2. Read the sheet       every URL and job ID already in the job sheet  →  "known" list
                         every enabled row in the Companies tab         →  extra sources
 3. For each source:
      a. search          ask the site for a list of postings (title, company, link, date)
      b. skip known      drop anything already in the sheet, or already seen this run
      c. filter #1       title must look like an internship; posting must be ≤ 30 days old
      d. fetch detail    download the full job description (one request per job)
      e. filter #2       must have a real description; must match the company's location rule
      f. append          add the surviving jobs to the bottom of the job sheet
 4. Log                  write one row per source to the Scrape log tab, print a summary table
```

The cheap filter (c) runs **before** fetching details (d), so jobs that are obviously wrong never cost a request.
A run stops adding jobs once it reaches `maxNewJobsPerRun` (80). This caps how much the matcher has to analyze.

### The capture server (browser extension)

The Chrome extension in `extension/` doesn't write to the sheet itself. When you click its icon on a
LinkedIn or JobStreet job page, it reads the page and posts plain values to a local server, which dedupes
and appends the row.

```
  Browser tab (job page)  →  extension reads the DOM  →  POST http://127.0.0.1:8787/capture
                              →  dedupe against the sheet  →  append row (or report duplicate)
```

- The server (`scraper/scripts/capture-server.js`) listens on `127.0.0.1` only, accepts JSON from browser
  extensions, and never fetches arbitrary URLs. It runs via `npm run capture`, or at logon with
  `npm run capture:install:win`. Logs go to `scraper/logs/capture.log`.
- Reading the page DOM means capture works while you're logged into LinkedIn and behind JobStreet's
  Cloudflare challenge — neither stops the extension.
- Captures bypass the scraper's title and age filters (you already decided you want this job); only the
  50-character description guard applies. Duplicates are detected with the same keys the scraper uses.

### The sources

| Source | Where its jobs come from | Set up in |
|---|---|---|
| **JobStreet MY** | The JSON search API and GraphQL "job details" query that JobStreet's own website calls. The job pages themselves block scripts, so they're never loaded. | `config.json` → `jobstreet.searches` |
| **LinkedIn** | LinkedIn's public, logged-out job search endpoints. No account, no cookies. Limited to the Internship experience level (`f_E=1`). | `config.json` → `linkedin.searches` |
| **Company careers pages** | One source per row in the **Companies** tab. See below. | Companies tab in the sheet |

#### How a careers page is read

The scraper looks at the **Careers URL** and picks the first approach that works:

1. **A known job board in the URL.** Greenhouse, Lever, Ashby, SmartRecruiters and Workday all have public JSON feeds,
   which are fast and reliable. For Workday, the **Title keywords** are used as the search text and **Location contains**
   uses Workday's own location filter. Fill both in for big companies.
2. **A known job board embedded in the page.** Many company sites are just a wrapper around one of the boards above.
   The scraper finds the embedded board link and uses its feed.
3. **Anything else.** The page's links are sent to your LLM (`LLM_API_KEY` in `.env`), which picks the ones that are
   individual job postings. Each posting page is then read, using the structured "JobPosting" data many sites include
   for Google, or the page text otherwise.

Pages that build their job list with JavaScript can't be read yet. The Scrape log says so when that happens.

### Filters (`config.json` → `filters`)

| Setting | Current value | Effect |
|---|---|---|
| `includeTitle` | intern / internship / industrial training / latihan industri / practical trainee | Title must match one of these, or the job is skipped |
| `excludeTitle` | none | Title must match none of these |
| `maxAgeDays` | 30 | Older postings are skipped (when the site gives a date) |
| Company **Title keywords** | per row | Title must contain one of them |
| Company **Location contains** | per row | Location must contain this text |

### Duplicates

Every job is identified by several keys: its job ID, its link without the query string, and the JobStreet or LinkedIn
number found inside the link. If any key is already in the sheet, the job is skipped. This works for rows
your extension captured too, even when their links look slightly different
(e.g. `…/job/95307438?ref=search` and `…/job/95307438` count as the same job).

What it **can't** catch:
- the same internship posted on JobStreet, LinkedIn **and** the company site (three different postings)
- a company deleting and reposting a job (new ID)
- a row you deleted from the sheet: the scraper only knows what's in the sheet now, so it may add the job again.
  To hide a job, move its row to another tab instead of deleting it.

### Staying polite (avoiding IP blocks)

- **Gaps between requests** to the same site, randomised between 0.7× and 1.6× of the base gap:
  LinkedIn ~3 s, JobStreet ~0.7 s, everything else ~0.8 s.
- **Back off when told to.** If a site answers `429`, `403` or `999`, the scraper stops contacting that site for the rest
  of the run and moves on to the other sources. The Scrape log shows "rate-limited or blocked". If the site sends a short
  `Retry-After` (≤ 60 s), the scraper waits once and tries again first.
- **Retries** on network errors and `5xx` server errors (2 retries, with a growing wait).
- **Never logged in.** A block only affects your IP's logged-out access for a while, never an account.

### What it writes

The scraper only **appends** to the end of the job sheet. It never edits, clears or deletes existing rows.

| Col | Field | Example |
|---|---|---|
| A | Captured at | `2026-10-21 08:00` |
| B | URL | `https://my.jobstreet.com/job/95307438` |
| C | Job ID | `95307438`, `gh:airbnb:7789554`, `wd:intel:JR0270001` |
| D | Work mode | `Remote`, `Hybrid` (blank if unknown) |
| E | Company | `Finexus Sdn Bhd` |
| F | Location | `Kuala Lumpur` |
| G | Description | full job description as plain text |
| H | Title | `Intern, Software Engineer` |
| I | Source | `JobStreet`, `LinkedIn`, `Careers (Workday)` |

Columns A–I are the same for both the scraper and the browser extension; the extension
fills them all in one go, the scraper too (title and source come from the search result).

---

## 2. The matcher (Apps Script)

### When it runs

- **Automatically:** after **Job Matcher → Turn on hourly auto-analyze**, a Google time trigger runs every hour.
  It analyzes new jobs and then writes tailored resumes for promising matches. It runs as you, so it uses your
  saved API key. Turn it off with **Turn off auto-analyze**.
- **By hand:** **Analyze new jobs**, **Analyze selected rows**, or **Re-analyze all jobs** from the menu.
  **Generate tailored resumes** processes the backlog or retries failed Docs.
  **Regenerate tailored resumes** re-runs every Should apply / Stretch job, trashes the old Docs and
  creates new ones.
  **Stop current run** (menu, or the red button in Settings) makes a running analysis or tailoring
  stop before its next batch, so it stops spending tokens. The batch already sent still finishes.

### What one run does

```
 1. Read the resume        from the hidden _Resume tab (saved via Settings)
 2. Find new jobs          rows in the job sheet with a URL and a description of 50+ characters
                           that don't yet have a non-error result in Matches
 3. Analyze in batches     5 jobs at a time, sent in parallel to the provider/model chosen in Settings
                           (DeepSeek, OpenAI, OpenRouter or Anthropic)
 4. Save                   one row per job in Matches; a re-analysis replaces that job's row
                           and keeps its existing tailored-resume link
 5. Tailor resumes         for Should apply / Stretch results: the LLM returns structured resume
                           JSON, the Doc template is rendered, and its URL goes in the Matches
                           "Tailored resume" column
 6. Stop at 5 minutes      Apps Script allows 6; analysis gets priority, then tailoring, and
                           anything left over is picked up by the next run
```

The scheduled run takes a lock first, so two runs never overlap.

### What the LLM is asked

The LLM plays a Malaysian technical recruiter. It gets the job (title, company, location, description,
trimmed to 12,000 characters) and your resume, and must answer with:

| Field | Meaning |
|---|---|
| **Verdict** | **Should apply** (meets most must-haves), **Stretch** (misses one or two), **Cannot apply** (fails a hard requirement) |
| **Match score** | 0–100 |
| **Summary** | 2–3 sentences explaining the verdict |
| **Matched requirements / Gaps / Dealbreakers** | bullet lists; **Dealbreakers** says `None` when nothing rules the candidate out |
| **Resume tips** | up to 3 honest changes to make for this job |

If the reply can't be read, or the API call fails, the row's verdict is **Error** with the reason in Summary.
Errored jobs count as "new" again, so the next run retries them.

> The prompt still judges like a full-time hire (e.g. years of experience). For internships it may be stricter than
> it should be.

### The tailored resume Doc

After a job gets **Should apply** or **Stretch**, the same run sends the job, your original resume and that row's
**Resume tips** to the LLM again. The reply is structured JSON: profile, education, experience, leadership,
extracurricular activities, awards, languages and references. Sections and bullets are reordered and reworded,
but the prompt forbids inventing employers, dates, skills, certifications or metrics.

The Doc follows `resume-template.docx` (Calibri, letter page, tight margins, thin section rules) and is
rendered from `RESUME_TEMPLATE` in `Config.gs`:

- centered name, headline and contact line (email and LinkedIn are clickable);
- section order: **PROFILE**, **EDUCATION**, **PROJECTS**, **WORKING EXPERIENCES**,
  **LEADERSHIP EXPERIENCES**, **EXTRACURRICULAR ACTIVITIES**, **AWARDS/ CERTIFICATIONS**,
  **LANGUAGES SKILLS**, **REFERENCES**;
- three-column education rows, bold-italic job titles with right-aligned dates, and compact bullets;
- date/text tables for leadership, extracurricular activities and awards;
- fixed **PROJECTS** entry for `https://adamzahari.dev`;
- compact **LANGUAGES SKILLS** row and two-column references.

The prompt asks for a 3-sentence profile and at most 3 bullets per role so the result normally fits on
one page; a second page is acceptable when the resume has too much relevant content.
Edit the `RESUME_TEMPLATE` block to change the portfolio text, font/layout settings or LinkedIn URL.

- The Doc is named `Resume – <Company> – <Title>` in the script owner's Drive.
- Its URL is written to the **Tailored resume** column in Matches.
- **Cannot apply** and **Error** jobs are skipped.
- A failed first call writes `Failed: …` in that column; the next hourly run retries it.
- Re-analyzing a job keeps its existing Doc link. Clear a link cell to have that job regenerated next run.
- **Job Matcher → Generate tailored resumes** processes the backlog (or retries) immediately.
- **Job Matcher → Regenerate tailored resumes** re-runs every Should apply / Stretch job, moves each old Doc to
  the trash, creates a fresh Doc, and replaces the **Tailored resume** link with the new Doc. Missing Docs are
  created, and the old Doc and link are kept if the LLM call or Doc write fails.

Each qualifying job costs one extra LLM call and one Doc creation; regenerating also trashes the previous Doc.

---

## 3. Where things live

| What | Where | In git? |
|---|---|---|
| Searches, filters, run cap | `scraper/config.json` | yes |
| Sheet ID, job tab name, LLM key for careers pages | `scraper/.env` | **no** |
| Google service account key | `scraper/service-account.json` | **no** |
| Scraper run output | `scraper/logs/scrape.log` | **no** |
| Companies to check | **Companies** tab in the sheet | — |
| LLM provider, model, API key for matching and tailoring | **Job Matcher → Settings** (key stored privately in your Google account) | — |
| Resume | **Job Matcher → Settings** (hidden `_Resume` tab) | — |
| Fixed resume template content | `Config.gs` → `RESUME_TEMPLATE` | yes |
| Tailored resume Docs | Your Google Drive; links in the Matches **Tailored resume** column | — |

### Code map

```
scraper/src/
  index.js            entry point: reads config + .env, builds the sources, runs everything
  scrape-service.js   the per-source loop: search → skip known → filter → detail → filter → append
  capture.js          extension capture: normalize → compose → dedupe → append (server-side)
  sources/
    jobstreet.js      JobStreet search API + GraphQL details
    linkedin.js       LinkedIn guest endpoints
    careers.js        Greenhouse, Lever, Ashby, SmartRecruiters, Workday, generic page + LLM
  identity.js         the keys used to spot duplicates
  filters.js          title / age / location / description rules
  repositories.js     the job sheet, Companies tab and Scrape log tab
  sheets.js           Google Sheets API client (service account)
  http.js             polite HTTP: gaps, retries, back-off on blocks
  llm.js              OpenAI-compatible client for reading careers pages
  text.js             HTML → text, "Posted 3 days ago" → date
scraper/scripts/
  capture-server.js   local HTTP server the extension posts to
  capture-task.ps1    registers the JerbCaptureServer logon task (Windows)

extension/
  background.js       click handler: read page → POST → toast + badge
  extract.js          reads the job page DOM (LinkedIn / JobStreet)
  toast.js            on-page result toast
  options.html/js     server URL, test connection, open sheet

src/  (Apps Script)
  Code.gs             menu, hourly trigger, sidebar functions
  Matching.gs         match prompt, reply parser, batch runner
  Tailoring.gs        tailored-resume JSON prompt, parser, batch runner
  Llm.gs              the four LLM providers
  Repositories.gs     settings, resume, job sheet, Matches, Doc template builder
  Config.gs           column layout, limits, verdict names, resume template
```

---

## 4. Everyday commands

```bash
cd scraper
npm run scrape:dry                  # preview, writes nothing
npm run scrape                      # run now
npm run scrape -- --only=careers    # one source type: jobstreet, linkedin, careers
npm run repair                      # fill missing work mode / company / location / description from the sources
npm run format:sheet                # style + freeze + protect the job sheet headers
tail -50 logs/scrape.log            # what the scheduled runs did
npm run schedule:install:win        # Windows: 08:00, 12:00, 16:00, 20:00
npm run schedule:remove:win         # Windows: stop the schedule
SCRAPE_HOURS="9 18" npm run schedule:install   # macOS: change the schedule
npm run schedule:remove             # macOS: stop the schedule
npm run capture                     # start the capture server (for the extension)
npm run capture:install:win         # Windows: run the capture server at logon
npm run capture:remove:win          # Windows: stop it
npm test                            # run the unit tests

cd ..
clasp push                          # upload Apps Script changes (src/) to the sheet
```

## 5. When something looks wrong

| Symptom | Likely cause | Fix |
|---|---|---|
| Scrape log: `0 results` for several runs | The site changed its API, or your search is too narrow | Try the search on the website. If it finds jobs there, the scraper needs fixing |
| Scrape log: `rate-limited or blocked` | Too many requests to that site | Do nothing; it usually clears within hours. Run less often or use fewer LinkedIn searches |
| Scrape log: `needs a browser` | That careers page builds its list with JavaScript | Look for the company on a job board (e.g. a Workday or Greenhouse link) and use that URL |
| `Tab "…" not found` | `JOB_SHEET_NAME` in `.env` doesn't match the tab name | Copy the exact tab name |
| `The caller does not have permission` | The sheet isn't shared with the service account | Share it with the `client_email` from `service-account.json` as Editor |
| New rows never get a verdict | Auto-analyze is off, or there's no resume or key | Turn on auto-analyze; check Settings. Errors appear under Extensions → Apps Script → Executions |
| Tailored resume column says `Failed: …` | The LLM reply or Doc creation failed | Run **Job Matcher → Generate tailored resumes** to retry immediately; otherwise the next hourly run retries |
| Tailored resume column stays empty | The job is Cannot apply/Error, or you just added the feature | Run **Generate tailored resumes**; errors appear in the Apps Script execution log |
| Existing Docs still use the old layout | Docs are only rewritten on request | Run **Job Matcher → Regenerate tailored resumes** |
| `You do not have permission to call DocumentApp.create` | The script has not been authorized for Google Docs yet | Run any menu action once and accept the new permission prompt |
