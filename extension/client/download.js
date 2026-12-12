'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const { servePreview } = require('./preview');

const formats = {
  both: 'bv*+ba/b/bv*',
  video: 'bv/bv*/b',
  audio: 'ba/b/b*',
  detect: 'bv*+ba/b/bv*/ba/b*'
};

function webUrl(value) {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || !url.hostname) throw new Error('Paste an HTTP or HTTPS media link.');
  return url.href;
}

function run(program, args, onLine, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    let remainder = '';
    if (signal) signal.cancel = () => child.kill();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (!onLine) { output += chunk; return; }
      const lines = (remainder + chunk).split(/\r?\n/);
      remainder = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-7000); });
    child.once('error', reject);
    child.once('close', code => {
      if (signal) signal.cancel = null;
      if (remainder && onLine) onLine(remainder);
      if (code === 0) return resolve({ output, errors });
      const lines = errors.trim().split(/\r?\n/).filter(Boolean);
      const message = lines.filter(line => /ERROR:|failed|forbidden|matches no streams|not contain any stream/i.test(line)).pop();
      const err = new Error((message || lines.pop() || 'Media tool stopped before finishing.').replace(/https?:\/\/\S+/g, '[source]'));
      err.diagnostic = errors;
      reject(err);
    });
  });
}

function cleanTitle(title) {
  return String(title || 'Media').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 65).replace(/[. ]+$/, '') || 'Media';
}

function checkRange(range, duration) {
  if (!range) return;
  if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start)
    throw new Error('End time must be after start time.');
  if (duration > 0 && range.end > duration + 0.08) throw new Error('The selected range extends past the end of this source.');
}

function createDownloader(binDir) {
  const windows = process.platform === 'win32';
  const ytdlp = path.join(binDir, windows ? 'yt-dlp-real.exe' : 'yt-dlp');
  const ffmpeg = path.join(binDir, windows ? 'ffmpeg.exe' : 'ffmpeg');
  const base = ['--ignore-config', '--no-playlist', '--playlist-items', '1', '--no-colors', '--encoding', 'utf-8',
    '--socket-timeout', '15', '--retries', '3', '--ffmpeg-location', binDir];
  const deno = path.join(binDir, windows ? 'deno.exe' : 'deno');
  const cookies = path.join(binDir, 'cookies.txt');
  if (fs.existsSync(deno)) base.push('--js-runtimes', 'deno:' + deno);
  if (fs.existsSync(cookies)) base.push('--cookies', cookies);

  async function metadata(url, mode, signal) {
    const result = await run(ytdlp, base.concat(['-f', formats[mode], '-S', 'res,vcodec:h264,acodec:aac',
      '--dump-single-json', '--', webUrl(url)]), null, signal);
    let info = JSON.parse(result.output);
    if (info.entries) info = info.entries.filter(Boolean)[0];
    if (!info) throw new Error('This link contains no downloadable media.');
    // Direct media links may carry their duration only in the container header.
    if (!info.duration && !info.is_live) {
      const remote = remoteInputs(previewFormat(info), { start: 0 });
      if (remote) {
        const header = await inspect(remote.args, signal);
        if (header.duration) info.duration = header.duration;
        if (header.audio && !header.video) info.vcodec = 'none';
      }
    }
    return info;
  }

  async function inspect(input, signal) {
    // FFmpeg prints the container and stream properties, then exits because there is no output.
    let details = '';
    try { await run(ffmpeg, ['-nostdin', '-hide_banner'].concat(Array.isArray(input) ? input : ['-i', input]), null, signal); }
    catch (error) { if (!error.diagnostic) throw error; details = error.diagnostic; }
    const time = details.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
    const video = details.split(/\r?\n/).find(line => /Stream #.*Video:/.test(line) && !/attached pic/i.test(line)) || '';
    const audio = details.split(/\r?\n/).find(line => /Stream #.*Audio:/.test(line)) || '';
    return {
      duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0,
      video, audio,
      copyVideo: /Video: h264\b/i.test(video) && /\byuv420p\b/.test(video),
      copyAudio: /Audio: aac\b/i.test(audio)
    };
  }

  function encode(mode, range, source, splitAudio) {
    const args = [];
    if (range) args.push('-t', String(range.end - range.start));
    if (mode !== 'audio') {
      args.push('-map', '0:V:0');
      if (!range && source && source.copyVideo) args.push('-c:v', 'copy');
      else args.push('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p');
    }
    if (mode !== 'video') {
      args.push('-map', (splitAudio ? '1' : '0') + ':a:0' + (mode === 'both' && !splitAudio ? '?' : ''));
      if (mode === 'audio') args.push('-c:a', 'pcm_s16le', '-ar', '48000');
      else if (!range && source && source.copyAudio) args.push('-c:a', 'copy');
      else args.push('-c:a', 'aac', '-b:a', '192k');
    }
    if (mode !== 'audio') args.push('-movflags', '+faststart');
    return args;
  }

  function remoteInputs(info, range) {
    const streams = info.requested_formats || [info];
    if (!streams.length || streams.length > 2 || streams.some(s => !/^https?:\/\//i.test(s.url || '') ||
        !/^(https?|m3u8(_native)?)$/.test(s.protocol) || s.has_drm || s.fragments || s.cookies || s.manifest_stream_number != null)) return null;
    if (streams.length === 2 && (streams[0].vcodec === 'none' || streams[1].acodec === 'none')) return null;
    const args = [];
    for (const stream of streams) {
      const headers = Object.assign({}, info.http_headers, stream.http_headers);
      const lines = Object.keys(headers).filter(key => /^[\w-]+$/.test(key) && !/[\r\n]/.test(headers[key]));
      args.push('-rw_timeout', '15000000');
      if (lines.length) args.push('-headers', lines.map(key => key + ': ' + headers[key] + '\r\n').join(''));
      args.push('-ss', String(range.start), '-i', stream.url);
    }
    return { args, split: streams.length === 2 };
  }

  function previewFormat(info) {
    const candidates = (info.formats || []).filter(f =>
      f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' &&
      /^https?$/.test(f.protocol) && !f.has_drm && !f.fragments && !f.cookies);
    candidates.sort((a, b) => Math.abs((a.height || 1080) - 360) - Math.abs((b.height || 1080) - 360));
    return candidates.length ? Object.assign({}, info, candidates[0], { requested_formats: null }) : info;
  }

  function openPreview(url, info, onDuration) {
    const stream = previewFormat(info);
    return servePreview({
      ffmpeg, max: Number(info.duration) || 0,
      inputs: start => remoteInputs(stream, { start }),
      async cache(dir, signal) {
        const result = await run(ytdlp, base.concat(['-N', '8', '-f', 'b[height<=480]/bv*[height<=480]+ba/b/bv*+ba/bv*/ba/b*',
          '-S', 'res:360', '--no-simulate', '--no-progress', '-P', dir, '-o', 'preview.%(ext)s',
          '--print', 'after_move:filepath', '--', webUrl(url)]), null, signal);
        const file = result.output.trim();
        if (path.dirname(path.resolve(file)) !== dir || !fs.existsSync(file)) throw new Error('Preview source unavailable.');
        if (!info.duration) {
          const header = await inspect(file, signal);
          if (header.duration) onDuration(header.duration);
        }
        return file;
      }
    });
  }

  async function download(options) {
    const { mode, range, onStatus } = options;
    if (!Object.prototype.hasOwnProperty.call(formats, mode)) throw new Error('Choose a media format.');
    const url = webUrl(options.url);
    checkRange(range);
    const dir = options.dir;
    fs.mkdirSync(dir, { recursive: true });
    const job = fs.mkdtempSync(path.join(dir, '.qvd-'));
    const ext = mode === 'audio' ? '.wav' : '.mp4';
    const converted = path.join(job, 'export' + ext);
    let info = options.info;
    let title;
    const flags = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];

    async function checkOutput() {
      const result = await inspect(converted);
      if (mode !== 'audio' && !result.video) throw new Error('No video stream in this file.');
      if (mode === 'audio' && !result.audio) throw new Error('No audio stream in this file.');
      if (!result.duration || (range && Math.abs(result.duration - (range.end - range.start)) > 0.16))
        throw new Error('The source did not return the selected duration.');
    }

    try {
      let clipped = false;
      if (range) {
        if (!info && !options.lookedUp) {
          onStatus('Reading clip information…');
          try { info = await metadata(url, mode); } catch (_) { /* the regular downloader can still handle the link */ }
        }
        if (info) {
          if (info.is_live) throw new Error('Use a recorded video link for clipping.');
          checkRange(range, info.duration);
          title = info.title;
          const remote = remoteInputs(info, range);
          if (remote) {
            onStatus('Fetching selected clip…');
            try {
              await run(ffmpeg, flags.concat(remote.args, encode(mode, range, null, remote.split), [converted]));
              await checkOutput();
              clipped = true;
            } catch (_) { onStatus('Range fetch unavailable. Downloading source to trim locally…'); }
          }
        }
      }
      if (!clipped) {
        let sourcePath;
        onStatus(range ? 'Downloading source for local trim…' : 'Downloading media…');
        const args = base.concat(['-N', '8', '--fragment-retries', '5', '--abort-on-unavailable-fragments', '--newline',
          '--no-simulate', '--progress', '--progress-delta', '1', '--progress-template', 'download:QVD_PROGRESS %(progress._percent_str)s',
          '--match-filter', '!is_live', '-f', formats[mode], '-S', 'res,vcodec:h264,acodec:aac', '--merge-output-format', 'mkv',
          '-P', job, '-o', 'src_%(title).65B.%(ext)s', '--windows-filenames', '--print', 'after_move:QVD_FILE %(filepath)j', '--', url]);
        await run(ytdlp, args, line => {
          if (line.startsWith('QVD_FILE ')) sourcePath = JSON.parse(line.slice(9));
          else if (line.startsWith('QVD_PROGRESS ')) onStatus('Downloading ' + line.slice(13).trim());
        });
        if (!sourcePath || path.dirname(path.resolve(sourcePath)) !== path.resolve(job) || !fs.existsSync(sourcePath))
          throw new Error('No finished file was returned. Use a direct link to a recorded video.');
        title = title || path.parse(sourcePath).name.replace(/^src_/, '');
        const source = await inspect(sourcePath);
        checkRange(range, source.duration);
        if (mode !== 'audio' && !source.video) throw new Error('This source has no video. Choose Audio only.');
        if (mode === 'audio' && !source.audio) throw new Error('This source has no audio track. Choose Video only.');
        onStatus(range ? 'Trimming clip…' : 'Preparing file for Premiere…');
        if (!range && mode === 'both' && path.extname(sourcePath).toLowerCase() === '.mp4' && source.copyVideo && (!source.audio || source.copyAudio)) {
          fs.renameSync(sourcePath, converted);
        } else {
          const inputs = range ? ['-ss', String(range.start), '-i', sourcePath] : ['-i', sourcePath];
          await run(ffmpeg, flags.concat(inputs, encode(mode, range, source, false), [converted]));
        }
        await checkOutput();
      }
      const cut = range ? '_' + range.start + '-' + range.end + 's' : '';
      const name = 'asset_' + Date.now() + '_' + randomBytes(3).toString('hex') + '_' + cleanTitle(title) + cut + ext;
      const result = path.join(dir, name);
      fs.renameSync(converted, result);
      return result;
    } finally {
      // Clean only this run's flat, private staging directory.
      try { for (const f of fs.readdirSync(job)) fs.unlinkSync(path.join(job, f)); fs.rmdirSync(job); } catch (_) {}
    }
  }
  return { metadata, download, openPreview };
}

function projectFolder(projectPath) {
  if (projectPath && path.isAbsolute(projectPath)) return path.join(path.dirname(projectPath), 'Assets');
  return path.join(os.homedir(), 'Downloads');
}

module.exports = { createDownloader, webUrl, checkRange, projectFolder };
