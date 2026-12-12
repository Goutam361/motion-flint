'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomBytes } = require('crypto');
const { spawn } = require('child_process');

// One short-lived loopback route per detected link. Its input is fixed by the panel.
async function servePreview({ ffmpeg, max, inputs, cache }) {
  const route = '/' + randomBytes(24).toString('hex');
  const sockets = new Set();
  const children = new Set();
  const signal = {};
  let folder, local, closed = false;

  function localFile() {
    if (!local) {
      if (!folder) folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qvd-preview-'));
      local = cache(folder, signal).catch(error => { local = null; throw error; });
    }
    return local;
  }

  const server = http.createServer(async (req, res) => {
    let params;
    try { params = new URL(req.url, 'http://localhost'); } catch (_) { res.writeHead(400).end(); return; }
    if (closed || req.method !== 'GET' || params.pathname !== route) { res.writeHead(404).end(); return; }
    const start = Number(params.searchParams.get('t') || 0);
    if (!Number.isFinite(start) || start < 0 || (max && start > max + 0.1)) { res.writeHead(400).end(); return; }
    const still = params.searchParams.get('frame') === '1';
    const remote = inputs(start);
    try {
      if (remote && !local && await send(remote)) return;
      if (closed || res.destroyed) return;
      const file = await localFile();
      if (closed || res.destroyed) return;
      if (!await send({ args: ['-ss', String(start), '-i', file], split: false })) throw new Error('Preview unavailable');
    } catch (_) {
      if (!res.headersSent && !res.destroyed) res.writeHead(502).end();
      else if (!res.destroyed) res.destroy();
    }

    function send(input) {
      return new Promise(resolve => {
        const scale = "scale=w='min(640,iw)':h='min(360,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
        const args = ['-nostdin', '-hide_banner', '-loglevel', 'error'].concat(input.args);
        if (still) args.push('-map', '0:V:0', '-an', '-frames:v', '1', '-vf', scale, '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2pipe');
        else args.push('-map', '0:V:0?', '-map', (input.split ? '1' : '0') + ':a:0?', '-sn', '-dn',
          '-vf', scale, '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-threads', '3',
          '-pix_fmt', 'yuv420p', '-b:v', '550k', '-g', '36', '-c:a', 'libopus', '-ac', '2', '-b:a', '64k',
          '-f', 'webm', '-live', '1', '-cluster_time_limit', '300', '-flush_packets', '1');
        const proc = spawn(ffmpeg, args.concat('pipe:1'), { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        children.add(proc);
        const cancel = () => { if (!proc.killed) proc.kill(); };
        res.once('close', cancel);
        proc.stdout.once('readable', () => {
          if (res.destroyed || !proc.stdout.readableLength) return;
          res.writeHead(200, { 'Content-Type': still ? 'image/jpeg' : 'video/webm', 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' });
          proc.stdout.pipe(res, { end: false });
        });
        proc.once('error', () => resolve(false));
        proc.once('close', code => {
          children.delete(proc);
          res.removeListener('close', cancel);
          if (res.headersSent && !res.destroyed) {
            if (code === 0) res.end(); else res.destroy();
          }
          resolve(res.headersSent || res.destroyed);
        });
      });
    }
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = 'http://127.0.0.1:' + server.address().port + route;
  return {
    url,
    close() {
      if (closed) return;
      closed = true;
      server.close();
      for (const socket of sockets) socket.destroy();
      const exits = Array.from(children, child => new Promise(resolve => { child.once('close', resolve); child.kill(); }));
      if (signal.cancel) signal.cancel();
      Promise.all(exits.concat(local ? [local.catch(() => {})] : [])).then(() => {
        if (!folder) return;
        try { for (const f of fs.readdirSync(folder)) fs.unlinkSync(path.join(folder, f)); fs.rmdirSync(folder); } catch (_) {}
      });
    }
  };
}

module.exports = { servePreview };
