# Jerb Capture

A browser extension for Firefox and Chrome/Edge that saves the LinkedIn or
JobStreet job you are viewing to the Jerb Matcher sheet with one click.

It reads the page directly, so it works whether you are logged into LinkedIn
or behind JobStreet's Cloudflare check. It posts plain values to a local
server (run from `../scraper`), which dedupes and appends to the sheet.

## Install

1. Start the capture server: in `scraper/`, run `npm run capture`
   (or install it to start at logon with `npm run capture:install:win`).
2. **Firefox:** Open `about:debugging`, select **This Firefox**, click
   **Load Temporary Add-on…**, and pick `manifest.json` inside this
   `extension/` folder. (For permanent loading in release Firefox, sign the
   packaged `.xpi` via AMO or use Firefox Developer Edition / Nightly with
   `xpinstall.signatures.required` disabled.)
3. **Chrome / Edge:** Open `chrome://extensions`, turn on **Developer mode**,
   click **Load unpacked**, and select this `extension/` folder.
4. Optionally open the extension **Options** (via `about:addons` -> **Jerb
   Capture** -> **Preferences** in Firefox) to set the server URL and test
   the connection.

## Use

Open a job description page on LinkedIn or JobStreet, then click the **Jerb
Capture** icon. A toast and badge show the result:

- `OK` — added to the sheet
- `DUP` — already in the sheet
- `!` — not captured (wrong page, no description, or server not running)

Each capture is a single user action: the extension never scrolls, clicks or
crawls on its own.