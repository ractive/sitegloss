# Sitegloss privacy policy

Sitegloss is a browser extension for marking web pages, for Chrome, Edge and Firefox. It has
no account of its own and no analytics. Your cases (marks, comments, screenshots, added images,
and the address, title and element details of each page you mark) and your settings stay in
your browser. Once you sign in, the browser also keeps your name and e-mail address, your
teams' names and their members' names, and the sign-in tokens. Your cases leave the browser
only when you start it:

- **Export or sync to a folder:** zip files where you choose. A cloud service that syncs that
  folder handles them under its own privacy policy.
- **An AI app:** while AI access is on, an AI app you connect can read your cases and the tab in
  front where Sitegloss may run, on any site if you allowed all sites (its address, title,
  screenshots, and an element's HTML and CSS, without form field values). This goes through a
  tab-mcp relay: unless you enter another, `tab-mcp.ractive.ch`, run by Sitegloss's developer,
  which passes it on without storing it ([its privacy statement](https://ractive.ch/tab-mcp/privacy/)).
  The AI app's provider handles it under its own privacy policy. Changes the AI app wants to
  make are asked first, unless you allowed them.
- **A team:** if you sign in to sitegloss.dev (or to another server you enter), your cases sync
  with your team there. The address of each marked page goes with the case; of its query,
  parameters that look like secrets are dropped first. Your team, and an AI app connected to
  the service, can see the address, so check where each mark was made ("Marked on") before
  you share a case. You sign in on the service's own page; Sitegloss never sees your
  password. What the service keeps is in [its privacy policy](https://sitegloss.dev/privacy/).

In Firefox, the browser asks for its own data collection consent before AI access or a team
sign-in starts. A screenshot shows what was on the screen: password fields are always blurred,
other form fields only if you turn that on, and fields inside embedded frames never.

Sitegloss does not sell your data, does not use it for advertising or to determine
creditworthiness, and uses it for nothing but marking pages and reviewing the marks. Its use of
the data it handles adheres to the Chrome Web Store User Data Policy, including the Limited Use
requirements.

**Your controls:** "Sign out" in the side panel stops the sync; "Stop AI access" (and
unticking "Keep AI access on", if you ticked it) ends AI access. Deleting a case deletes it in
your browser (only its id stays, for up to 30 days, until your team has the deletion), and for
your team when you are signed in. Removing the extension deletes everything it kept in your
browser; files it wrote stay until you delete them.

**Contact:** Jean-Pierre Bergamin, <https://ractive.ch>, james@ractive.ch. Source code:
<https://github.com/ractive/sitegloss>.

Last changed: 13 December 2026.
