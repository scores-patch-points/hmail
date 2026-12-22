# hmail

Send one email to many people from your own Gmail or Workspace account, in batches, with opens and clicks tracked.

`docs/index.html` is the whole website. It makes each visitor their own mailer in their own Cloudflare account.

## The code

- `docs/index.html` - the website, and the mailer's own screens.
- `app/` - the mailer: sends in batches over Gmail SMTP, tracks opens and clicks. `sheet.gs` optionally copies records to a Google Sheet.
- `helper/` - makes a temporary Cloudflare account and installs the mailer in it, after the visitor accepts Cloudflare's terms.
- `build.py` - rebuilds `app/page.mjs` and `helper/bundle.mjs` after you edit the page or the mailer.
- `npm test` - runs against stand-ins; sends nothing and contacts no one. Needs Node 24 and Python 3.

Signing in on the website finds your mailer by email. The helper keeps that list (email hashed), and only the holder of the email's app password can set an entry.
