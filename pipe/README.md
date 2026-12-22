# The pipe

A web page may not call Cloudflare's API, and Cloudflare refuses account creation from a Worker. This small program,
run on an ordinary server, carries the bytes the visitor's browser has already sealed (TLS) to `api.cloudflare.com` and
nowhere else. It cannot read the account key or the claim link. It can see a visitor's address and when they connected.

1. Add a DNS record: type A, name `pipe`, in your domain, pointing to the server.
2. Copy this folder to the server, then run `sudo ./install.sh` and `sudo certbot --nginx -d pipe.hyphae.social`.
3. `https://pipe.hyphae.social/health` should say `ok`. The website's "Make my mailer" button then appears by itself.

To remove it: `sudo systemctl disable --now pipe` and delete the nginx site.
