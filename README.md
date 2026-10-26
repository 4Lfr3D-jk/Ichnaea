# Ichnaea

**External audit of marketing tracking and consent** — GA4, Meta Pixel, Google Ads and consent banners (CMP).

[Version française](README.fr.md)

Ichnaea opens a website in a sandboxed browser, watches what tracking requests leave the page
**before** any consent choice, **after a refusal** and **after an acceptance**, and turns those
observations into a report of technical findings.

> Ichnaea reports **technical findings only**. It never issues a legal verdict on GDPR, ePrivacy
> or any regulator's guidance.

## Quick start (no coding needed)

1. Install **Node.js** (free) from [nodejs.org](https://nodejs.org) — choose the “LTS” version.
2. On this GitHub page, click **Code → Download ZIP**, then unzip the folder.
3. Open the **Terminal** (macOS: Terminal app; Windows: PowerShell) in that folder and run, once:
   ```bash
   npm install
   npx playwright install chromium
   ```
4. Run an audit:
   ```bash
   npm run audit -- https://www.your-site.com/
   ```
5. Open the `report.html` file shown at the end in your web browser. Issues are sorted from most to
   least severe, each with its evidence.

Prefer to let an AI do it? See [Using Ichnaea with AI](#using-ichnaea-with-ai).

## What it checks

**Tools recognised** (by what they send, not by the script they load): GA4, Universal Analytics,
Google Ads, Meta Pixel, Piano Analytics (AT Internet), TikTok Pixel, LinkedIn Insight, Criteo,
Microsoft Clarity, Microsoft Ads (Bing UET).

**Consent banners**: the [autoconsent](https://github.com/duckduckgo/autoconsent) rule set
(Didomi, OneTrust, Axeptio, Complianz, AppConsent…) plus a text-based TrustCommander rule.

| Rule | What it means |
|------|---------------|
| `tracking-before-consent` | A measurement request left before any answer to the banner |
| `tcf-signal` | The IAB TCF consent signal sent to ad partners contradicts the user's choice |
| `tracking-after-refusal` | A measurement request left after the user clicked “Refuse” |
| `consent-mode-ping` | Google Consent Mode “cookieless” requests sent with storage denied (low severity) |
| `tracking-cookie-before-consent` | A tracking cookie (`_ga`, `_fbp`, `_gcl_au`…) set before any choice |
| `duplicate-transaction` | The same GA4 `purchase` / `refund` transaction sent more than once |
| `duplicate-event` | The same event sent twice within one second |
| `missing-ecommerce-param` | GA4 e-commerce event with a value but no currency, or a purchase without `transaction_id` |
| `html-in-datalayer` | Executable HTML/JS found in a dataLayer value (injection risk) |
| `pii-in-tracking` | Personal data detected in a tracking request |
| `consent-action-unverified` / `audit-incomplete` | The test could not be completed: nothing is concluded |

Every finding has a **classification** (`fait` = observed, `probable` = strong evidence,
`invérifiable` = could not be verified), a **severity**, a **confidence** level and its **evidence**.
Findings are decided by deterministic rules: the same capture always gives the same findings.
A language model may later help explain findings; it never decides them.

## Requirements

- Node.js LTS (24 or later)
- macOS, Linux or Windows

## Install

```bash
npm install
npx playwright install chromium
```

## Usage

```bash
# audit up to 3 pages of a site
npm run audit -- https://www.example.com/ https://www.example.com/checkout

# audit the bundled test site (explicit test mode)
npm run audit -- --test-site

# open the browser on screen (for your own sites that block automated browsers)
npm run audit -- --visible https://www.your-site.com/
```

Reports are written locally to `./ichnaea-reports/<host>-<date>/`:

- `report.html` — human-readable report, self-contained
- `report.json` — capture and findings (`ichnaea-report/1` schema)

## Using Ichnaea with AI

**Option 1 — let an AI assistant run everything.** Open the Ichnaea folder in an AI assistant that
can use a terminal (for example Claude Code or Cursor) and write, in plain words:

> Install this tool, audit https://www.your-site.com/ and explain the results to me simply.

The assistant installs Ichnaea, runs the audit, reads `report.json` and answers you. You can then ask:

> Which issues are the most serious? · Write a ticket for our developer about issue 1. ·
> Is our tracking still sending data after a refusal?

**Option 2 — from a normal chat, with the MCP server (Claude Desktop, Cursor…).** After the
installation (steps 1–3 of the quick start):

1. In the Ichnaea folder, run `npm run mcp:config`. It prints a configuration block with the right
   paths for your computer.
2. In Claude Desktop: **Settings → Developer → Edit Config**, paste that block into
   `claude_desktop_config.json` (merge it with any existing `mcpServers`), save, and restart Claude Desktop.
3. In a conversation, simply write: *“Audit https://www.your-site.com/ and explain the results.”*

Reports are saved in the `ichnaea-reports` folder of your home directory. The MCP server runs on
your computer: it works in desktop apps, not in a browser chat on claude.ai.

**Option 3 — only explain a report.** After an audit, drop `report.json` into any AI chat and ask
“explain this report to me”.

- **The AI explains, it never decides.** Findings come only from Ichnaea's deterministic rules; the
  AI must not add, remove or reclassify them.
- **Privacy note.** Personal data is already masked in `report.json`, but sending it to an online AI
  service takes it off your machine (it still contains the audited URLs and tracking details).
  That is your choice to make each time.

## Responsible use

- Audit sites you own or are allowed to test. Ichnaea visits pages like a normal visitor and never
  bypasses anti-bot protections, but auditing third parties remains your responsibility.
- Findings are technical observations of a few pages at a given time. Verify them manually before
  sharing anything about a third party, and never present them as a legal verdict.

## Security model

Full details and how to report a vulnerability: [SECURITY.md](SECURITY.md).

Ichnaea visits websites you do not control, so it treats every page as hostile.

- **Network guard.** All browser traffic goes through a local guard proxy. For every request and
  every redirect step it resolves DNS itself, rejects private, loopback, link-local and cloud
  metadata addresses (IPv4 and IPv6), then connects to the verified IP (no DNS rebinding).
  Only ports 80 and 443 are allowed. WebRTC and QUIC are disabled.
- **Sandbox.** Chromium always runs with its sandbox enabled, in a throwaway profile.
- **Limits.** 5 redirects, 30 s per page, 3 min per audit, 3 pages.
- **Nothing leaves your machine.** No telemetry, no upload. Reports stay on disk.
- **Personal data masked at capture.** E-mails, phone numbers, hashes and tokens found in URLs,
  request bodies and the dataLayer are replaced by `[masqué:<type>]` before anything is stored.
- **Safe report.** Every value is HTML-escaped by construction, and the report carries a strict
  Content-Security-Policy that forbids any script.
- **Test mode** is the only exception: it allows the local test site (127.0.0.1) and nothing else.

## Development

```bash
npm test              # all tests (unit + end-to-end in Chromium)
npm run eval          # engine vs. ground truth on the test site
npm run bench -- urls.txt   # audit a list of real sites (one URL per line), 4 at a time
npm run typecheck
```

The test site (`test-site/`) contains five deliberate, documented defects. Its ground truth is in
[`test-site/EXPECTED_FINDINGS.md`](test-site/EXPECTED_FINDINGS.md); `npm run eval` must find all
five and nothing else.

## Known limitations

- Consent banners are recognised through the
  [autoconsent](https://github.com/duckduckgo/autoconsent) rule set. An unknown or custom banner
  makes refusal/acceptance results `invérifiable`, never a guessed conclusion.
- “Accept or subscribe” walls have no refuse button: refusal cannot be tested there.
- Many large sites block automated browsers (HTTP 403). Ichnaea reports it and never tries to
  get around those protections. For your own site, use `--visible` or allowlist the auditor.
- Only what the browser sends is visible: server-side tracking (Meta CAPI, server-side GTM
  forwarding) is out of reach of an external audit.
- Each page is audited on its own; journeys across several pages are not tested yet.
- Tested on 20 French websites (October 2026): the full refuse/accept test ran on about half of
  them; the rest blocked automated browsers or used a banner Ichnaea cannot drive yet.
- The redirect limit applies to audited pages and same-process frames; cross-site iframes are
  still subject to the network guard.

## License

MIT © 2026 HMI — see [LICENSE](LICENSE).

Third-party: `@duckduckgo/autoconsent` is used unmodified under the
[Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/).
