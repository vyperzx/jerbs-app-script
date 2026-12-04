# Jerb Matcher

Google Sheets add-on script that checks captured job descriptions against a resume
using DeepSeek, OpenAI, OpenRouter or Anthropic. It also writes a tailored version of
the resume for each promising job and saves it as a Google Doc.

## Files (`src/`)

| File | Role |
|---|---|
| `Code.gs` | Composition root: menu actions and sidebar functions |
| `Config.gs` | Constants: column layout, batch size, verdicts, resume template |
| `Llm.gs` | Provider contract, the four providers, `LlmClient` |
| `Repositories.gs` | Settings, resume, job sheet, Matches sheet, Google Doc storage and template builder |
| `Matching.gs` | Prompt builder, reply parser, `JobMatchingService` |
| `Tailoring.gs` | Tailored-resume JSON prompt, parser, `ResumeTailoringService` |
| `Sidebar.html` | Settings panel |
| `appsscript.json` | Apps Script manifest |

`scraper/` is a separate Node script that finds jobs on JobStreet, LinkedIn and company
careers pages and adds them to the job sheet. See `scraper/README.md`. `extension/` is a
Chrome extension that captures the job you are viewing with one click (see below). Turn on
**Job Matcher → Turn on hourly auto-analyze** so new rows get analyzed automatically.
See `HOW-IT-WORKS.md` for the full flow.

The tailored Doc follows `resume-template.docx` (Calibri, section order and rules),
configured in `Config.gs` (`RESUME_TEMPLATE`). That block also holds the fixed portfolio
project and LinkedIn URL; edit those values to change the fixed content. Use
**Job Matcher → Regenerate tailored resumes** to rebuild existing Docs after changing the
template; the old Docs are moved to the trash and the **Tailored resume** links are replaced
with the new ones.

## One-time setup

The fastest path is the bootstrap script. It creates (or adopts) the spreadsheet,
attaches a bound Apps Script project, prepares the tabs, shares the sheet with the
scraper's service account, writes `scraper/.env`, and prints the sheet URL.

1. Install Node.js 22 or newer, then: `npm install -g @google/clasp`
2. Turn on **Google Apps Script API** at https://script.google.com/home/usersettings
3. `clasp login` (sign in with the Google account that will own the sheet)
4. Create the scraper's Google service account key at `scraper/service-account.json`
   (see `scraper/README.md`)
5. `cd scraper && npm install && npm run setup`

`npm run setup`:

- reuses `.clasp.json` when its Script ID is bound to a sheet you can open;
- otherwise creates a new spreadsheet and a bound Apps Script project (and pushes `src/`);
- shares the sheet with the service account and creates the **Companies** and
  **Scrape log** tabs;
- writes `SHEET_ID` and `JOB_SHEET_NAME` to `scraper/.env`;
- prints the spreadsheet URL. Run `npm run setup:url` to print it again.

If the Script ID already exists and is bound, setup does **not** push. Compare first
(run this in a temporary folder, not the repo, so `.clasp.json` is not overwritten):

```bash
clasp clone <scriptId> --rootDir src
# compare the cloned src/ with this repo's src/
```

Then, back in the repo:

```bash
clasp push
```

If you prefer the manual path: paste the sheet's Script ID into `.clasp.json` in place
of `PASTE_YOUR_SCRIPT_ID_HERE`.

## Daily use

```bash
clasp push            # upload src/ to Apps Script (replaces ALL files there)
clasp push --watch    # re-upload on every save
clasp pull            # download edits made in the online editor
clasp open-script     # open the project in the browser
```

`clasp push` replaces the whole remote project, so any file that exists only in the
online editor is deleted. Run `clasp pull` first if you've edited online.

## Browser extension (one-click capture)

Save the LinkedIn or JobStreet job you are looking at straight to the sheet:

1. Start the local capture server: `cd scraper && npm run capture` (or install it to
   start at logon with `npm run capture:install:win`).
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click
   **Load unpacked**, and select the `extension/` folder.
3. Open a job description page on LinkedIn or JobStreet and click the **Jerb Capture** icon.

A toast and badge show the result: `OK` (added), `DUP` (already in the sheet) or `!`
(failed). See `extension/README.md`.

## Git

```bash
git init
git add .
git commit -m "Jerb Matcher"
git remote add origin https://github.com/<you>/jerb-matcher.git
git push -u origin main
```

Never commit `.clasprc.json`: it holds your Google login. It is in `.gitignore`.
The script ID in `.clasp.json` is not a secret, but keep the repo private if you prefer.
