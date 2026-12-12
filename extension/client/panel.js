'use strict';

(function () {
  const cs = new CSInterface();
  const path = require('path');
  const root = cs.getSystemPath(SystemPath.EXTENSION);
  const media = require(path.join(root, 'client', 'download.js'));
  const engine = media.createDownloader(path.join(root, 'bin'));
  const byId = id => document.getElementById(id);
  const form = byId('downloadForm');
  const trim = byId('trim');
  const start = byId('start');
  const end = byId('end');
  const left = byId('startSlider');
  const right = byId('endSlider');
  const urlBox = byId('videoUrl');
  const monitor = createPreviewPlayer();
  let duration = 0;
  let busy = false;
  let detected = null;
  let pending = null;
  let detectTimer;
  const mode = () => form.querySelector('input[name=mode]:checked').value;
  const range = () => ({ start: start.valueAsNumber, end: end.valueAsNumber });
  const seconds = n => String(Math.round(n * 100) / 100);
  const message = (text, kind) => {
    byId('status').textContent = text;
    byId('status').className = kind || '';
  };
  function detail(text) {
    byId('details').hidden = false;
    byId('log').textContent += text + '\n';
  }
  function host(command) {
    return new Promise(resolve => cs.evalScript(command, resolve));
  }
  function render() {
    byId('clip').hidden = !trim.checked || !detected;
    byId('downloadBtn').disabled = !detected || busy;
    byId('detectBtn').disabled = !!pending || busy;
    byId('detectBtn').textContent = pending ? 'Detecting…' : detected ? 'Recheck' : 'Detect';
    trim.disabled = !detected;
    byId('ruler').hidden = !duration;
    const r = range();
    monitor.setRange(trim.checked && detected ? r : null);
    const max = duration || 1;
    left.max = right.max = max;
    left.value = Number.isFinite(r.start) ? r.start : 0;
    right.value = Number.isFinite(r.end) ? r.end : max;
    left.setAttribute('aria-valuetext', left.value + ' seconds');
    right.setAttribute('aria-valuetext', right.value + ' seconds');
    const at = value => 'calc(' + (100 * value / max) + '% + ' + (7 - 14 * value / max) + 'px)';
    byId('selection').style.left = at(left.valueAsNumber);
    byId('selection').style.right = at(max - right.valueAsNumber);
    const valid = r.end > r.start && r.start >= 0 && (!duration || r.end <= duration + 0.08);
    byId('length').textContent = valid ? seconds(r.end - r.start) + 's clip' : 'Check range';
  }
  function resetSource() {
    clearTimeout(detectTimer);
    if (pending && pending.signal.cancel) pending.signal.cancel();
    pending = null;
    detected = null;
    duration = 0;
    start.value = '0';
    end.value = '';
    monitor.clear();
    render();
  }
  async function detect() {
    if (busy || pending) return;
    let url;
    try { url = media.webUrl(urlBox.value.trim()); } catch (_) { message('Paste a valid HTTP or HTTPS media link.', 'error'); return; }
    resetSource();
    const item = {url, signal: {}, at: Date.now()};
    pending = item;
    render();
    message('Detecting source…');
    try {
      const info = await engine.metadata(url, 'detect', item.signal);
      if (pending !== item) return;
      if (info.is_live) throw new Error('Use a recorded video link to preview and select a clip.');
      const service = await engine.openPreview(url, info, value => {
        if (detected !== item || !Number.isFinite(value) || value <= 0) return;
        duration = value;
        if (!end.value) end.value = seconds(value);
        monitor.setDuration(value);
        render();
      });
      if (pending !== item) { service.close(); return; }
      detected = item;
      item.info = info;
      duration = Number(info.duration) || 0;
      end.value = duration ? seconds(duration) : '';
      monitor.show(info, service);
      message(duration ? '' : 'Source duration unavailable. You can still preview or enter clip times.');
    } catch (error) {
      if (pending === item) message('Detection failed. ' + error.message, 'error');
    } finally {
      if (pending === item) { pending = null; render(); }
    }
  }
  urlBox.addEventListener('input', event => {
    resetSource();
    message('');
    byId('details').hidden = true;
    try { media.webUrl(urlBox.value.trim()); } catch (_) { return; }
    const delay = event.inputType === 'insertFromPaste' ? 0 : 450;
    detectTimer = setTimeout(detect, delay);
  });
  byId('detectBtn').addEventListener('click', detect);
  trim.addEventListener('change', render);
  [start, end].forEach(input => {
    input.addEventListener('input', render);
    input.addEventListener('change', () => monitor.jump(input.valueAsNumber));
  });
  function move(handle, value) {
    if (handle === left) start.value = seconds(Math.max(0, Math.min(value, (end.valueAsNumber || 0.1) - 0.1)));
    else end.value = seconds(Math.min(Number(right.max), Math.max(value, (start.valueAsNumber || 0) + 0.1)));
    render();
  }
  [left, right].forEach(handle => {
    handle.addEventListener('input', () => move(handle, handle.valueAsNumber));
    handle.addEventListener('change', () => monitor.jump(handle.valueAsNumber));
  });
  function mark(input) {
    const at = Number(seconds(monitor.time()));
    if ((input === start && end.value && at >= end.valueAsNumber) || (input === end && at <= start.valueAsNumber)) {
      message('End time must be after start time.', 'error');
      return;
    }
    input.value = at;
    render();
    message('');
  }
  byId('markStart').addEventListener('click', () => mark(start));
  byId('markEnd').addEventListener('click', () => mark(end));
  byId('ruler').addEventListener('click', event => {
    if (busy || event.target === left || event.target === right) return;
    const box = byId('ruler').getBoundingClientRect();
    const value = Math.max(0, Math.min(1, (event.clientX - box.left - 7) / (box.width - 14))) * Number(right.max);
    const handle = Math.abs(value - left.valueAsNumber) < Math.abs(value - right.valueAsNumber) ? left : right;
    move(handle, Math.round(value * 10) / 10);
    monitor.jump(handle.valueAsNumber);
    handle.focus();
  });
  function literal(value) {
    return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  }
  async function submit() {
    if (busy || pending) return;
    let url, cut;
    try {
      url = media.webUrl(urlBox.value.trim());
      if (!detected || detected.url !== url) { await detect(); return; }
      cut = trim.checked ? range() : null;
      media.checkRange(cut, duration);
    } catch (error) {
      message(url ? error.message : 'Paste a valid HTTP or HTTPS media link.', 'error');
      return;
    }
    const selected = mode();
    const bin = byId('binName').value.trim() || 'Downloaded Assets';
    monitor.pause();
    busy = true;
    byId('controls').disabled = true;
    byId('log').textContent = '';
    byId('details').hidden = true;
    let file;
    try {
      message('Preparing download…');
      const savedProject = await host('QuickDownloaderHost.getProjectPath()');
      if (savedProject === 'EvalScript error.') throw new Error('Premiere did not respond. Reopen the panel and try again.');
      let folder = media.projectFolder(savedProject);
      const fs = require('fs');
      try { fs.mkdirSync(folder, { recursive: true }); fs.accessSync(folder, fs.constants.W_OK); }
      catch (_) { folder = media.projectFolder(''); }
      const info = selected === 'both' && Date.now() - detected.at < 120000 ? detected.info : null;
      file = await engine.download({ url, mode: selected, range: cut, dir: folder, info, onStatus: message });
      detail('Saved to ' + file);
      message('Importing into Premiere…');
      const call = 'QuickDownloaderHost.importAndInsertToTimeline(' + literal(file.replace(/\\/g, '/')) + ',' + literal(bin) + ',false)';
      let answer;
      try { answer = JSON.parse(await host(call)); } catch (_) {}
      if (!answer || !answer.success) throw new Error(answer && answer.error || 'Premiere did not confirm the import.');
      message('Imported into ' + bin + '.', 'success');
      urlBox.value = '';
      resetSource();
    } catch (error) {
      const text = (file ? 'File saved. Import failed. ' : '') + error.message;
      message(text, 'error');
      detail(text);
    } finally {
      busy = false;
      byId('controls').disabled = false;
      render();
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); submit(); });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.tagName === 'SUMMARY' || event.target.closest('button[type=button], #preview')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) submit();
  });
  try { cs.registerKeyEventsInterest(JSON.stringify([{ keyCode: 13 }])); } catch (_) {}
  window.addEventListener('unload', resetSource);
  resetSource();
}());
