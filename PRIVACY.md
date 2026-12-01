# SG PhishGuard privacy policy

SG PhishGuard is a browser extension that warns you before you enter or type into a scam website.
It is built so that, by default, nothing about your browsing ever leaves your device.

## What it does on your device

- **Web addresses.** Every page you open, and every link you point at, is scored by rules that run
  inside the extension. The address is not sent anywhere.
- **Page content.** Only when a page has a password or payment field, the extension reads the page
  title, the first few thousand characters of its visible text, and the website the login form
  sends to, to see whether the page is imitating a bank or another brand. This is scored on your
  device and never stored or sent.
- **Settings and counters.** Your settings, your list of trusted sites and the two counters on the
  settings page ("scam pages blocked", "warnings shown") are kept in your browser's local storage.
  You can reset the counters and export or delete your settings at any time.

## What it downloads

Once a day it downloads three public lists of known phishing sites (Phishing.Database from
raw.githubusercontent.com, the OpenPhish feed and the Phishing Army list). These are plain
downloads of the whole list: no cookies, and nothing about you or your browsing is included. Each
can be switched off in Settings.

## Optional features (all off until you switch them on)

Each of these asks the browser for permission when you turn it on, and each sends something to a
third party only while it is on:

- **Check how new a website is.** The name of each website you visit (for example `example.com`,
  never the full address or the page you are on) is looked up in the public domain registry through
  rdap.org, at most once a week per site.
- **Expand short links.** A short link (bit.ly and similar) is followed with a request to the
  short-link service, which learns that the link was checked.
- **Google Safe Browsing.** The address being checked is sent to Google using an API key you supply.

## What it never does

- No analytics, telemetry, advertising, tracking or accounts.
- No remote code: everything the extension runs is in the package you installed.
- Nothing is sold or shared, and nothing is used for any purpose other than warning you about
  scam websites.

## Reporting a page

The "Report this page" button opens the government ScamShield website and copies the address to
your clipboard so you can paste it there. Nothing is sent until you submit that form yourself.

## Contact

Questions or concerns: open an issue at https://github.com/madlyhayhay/sg-phishguard/issues.
