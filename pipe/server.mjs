#!/usr/bin/env node
// pipe/server.mjs: a blind pipe from a web page to Cloudflare's API. A browser may not call that API itself, so it seals its own TLS connection
// (libcurl.js) and this program only moves the sealed bytes: it cannot read the account key or the claim link, or change what is installed.
// It goes to ONE place (api.cloudflare.com:443), keeps no log and no record. What it can see: a visitor's address, when, and how many bytes.
//   node app/pipe/server.mjs [--port 8794] [--origin https://your.app]          then put  window.EODB_PIPE='wss://your.host/'  in app/config.js
// It cannot run as a Cloudflare Worker: Workers may not open raw connections to Cloudflare's own addresses.
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DESTINATION = 'api.cloudflare.com:443';
// typed in, not measured: enough for a setup, too little to be worth borrowing
export const LIMITS = { bytes: 2 * 1024 * 1024, ms: 3 * 60_000, open: 50, openPerAddress: 8, perAddress: 60, windowMs: 10 * 60_000 };

const frame = (opcode, payload) => {
  const n = payload.length, head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
};

export function serve(opts = {}) {
  const limits = { ...LIMITS, ...(opts.limits || {}) }, origins = opts.origins?.length ? new Set(opts.origins) : null;
  const dial = opts.dial || (() => net.connect({ host: 'api.cloudflare.com', port: 443 }));
  const open = new Map(), recent = new Map(), sockets = new Set();   // memory only
  const why = opts.why ? (reason) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${reason}\n`) : () => {};   // for trying it out: never who
  let total = 0;
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'text/plain; charset=utf-8', ...(req.url === '/health' ? { 'Access-Control-Allow-Origin': '*' } : {}) });
    res.end(req.url === '/health' ? 'ok' : 'This only carries sealed traffic to Cloudflare’s API.');
  });
  server.on('upgrade', (req, ws) => {
    const refuse = (code, reason) => { why(`refused: ${code} ${reason}`); ws.end(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\n\r\n`); };
    ws.on('error', () => {});
    const key = req.headers['sec-websocket-key'], where = String(req.url || '').slice(1);
    if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') return refuse(400, 'Bad Request');
    if (origins && !origins.has(req.headers.origin)) return refuse(403, 'Forbidden');
    if (where !== DESTINATION) return refuse(403, 'Forbidden');
    const direct = req.socket.remoteAddress || '', who = /^(::1|127\.|::ffff:127\.)/.test(direct) ? String(req.headers['x-real-ip'] || direct) : direct;
    const now = Date.now(), lately = (recent.get(who) || []).filter((t) => now - t < limits.windowMs);
    if (total >= limits.open || (open.get(who) || 0) >= limits.openPerAddress || lately.length >= limits.perAddress) return refuse(429, 'Too Many Requests');
    lately.push(now); recent.set(who, lately);
    if (recent.size > 10000) recent.clear();

    const tcp = dial();
    let moved = 0, held = Buffer.alloc(0), over = false;
    total++; open.set(who, (open.get(who) || 0) + 1); sockets.add(ws);
    const end = () => {
      if (over) return; over = true; clearTimeout(timer); total--; sockets.delete(ws);
      const left = (open.get(who) || 1) - 1; if (left) open.set(who, left); else open.delete(who);
      tcp.destroy(); if (ws.writable) ws.end(frame(8, Buffer.alloc(0)));
      setTimeout(() => ws.destroy(), 1000).unref();
    };
    const timer = setTimeout(end, limits.ms); timer.unref();
    const count = (n) => { moved += n; if (moved > limits.bytes) end(); return !over; };
    tcp.on('data', (d) => { if (count(d.length) && !ws.write(frame(2, d))) { tcp.pause(); ws.once('drain', () => tcp.resume()); } });
    tcp.on('error', (e) => { why(`could not reach Cloudflare: ${e.code || 'error'}`); end(); }); tcp.on('close', end);
    ws.on('close', end); ws.on('error', end);
    ws.on('data', (chunk) => {
      held = Buffer.concat([held, chunk]);
      while (!over && held.length >= 2) {
        const opcode = held[0] & 15;
        let n = held[1] & 127, at = 2;
        if (n === 126) { if (held.length < 4) return; n = held.readUInt16BE(2); at = 4; } else if (n === 127) { if (held.length < 10) return; n = Number(held.readBigUInt64BE(2)); at = 10; }
        if (!(held[1] & 128) || n > limits.bytes) return end();   // a browser always masks
        if (held.length < at + 4 + n) return;
        const mask = held.subarray(at, at + 4), data = Buffer.from(held.subarray(at + 4, at + 4 + n));
        for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
        held = held.subarray(at + 4 + n);
        if (opcode === 8) return end();
        if (opcode === 9) ws.write(frame(10, data));
        else if (opcode !== 10 && count(data.length)) tcp.write(data);
      }
    });
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    ws.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port || 0, opts.host || '127.0.0.1', () => resolve({ port: server.address().port, close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); server.closeAllConnections(); }) }));
  });
}

if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) {
  const argv = process.argv.slice(2), value = (f) => argv.flatMap((a, i) => (a === f && argv[i + 1] ? [argv[i + 1]] : []));
  const s = await serve({ port: Number(value('--port')[0]) || 8794, origins: value('--origin'), why: argv.includes('--why') });
  process.stdout.write(JSON.stringify({ listening: `127.0.0.1:${s.port}`, to: DESTINATION }) + '\n');
}
