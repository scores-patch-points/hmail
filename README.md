# hmail

Read your inbox, keep your contacts and send to a list, from your own Gmail or Workspace accounts.

`docs/index.html` is the whole website. The data stays in your Google account: each account runs its own copy of a
small Google Apps Script, and the website talks only to that.

## The code

- `docs/index.html` - the website.
- `script/` - the Google Script: inbox, contacts, sending by BCC with a review code, and the encrypted backup.
- `prentice/` - the steps an agent takes to set the script up, and the ones it leaves to you.
- `app/health.mjs` - which addresses bounce or go quiet; `build.py` copies it into the script.
- `npm test` - runs against stand-ins; sends nothing and contacts no one.
