'use strict';

function createPreviewPlayer() {
  const id = key => document.getElementById(key);
  const player = id('player'), still = id('still'), seek = id('seek'), play = id('play');
  const monitor = id('preview').querySelector('.monitor');
  let videoRatioKnown = false;
  function fit(width, height) {
    if (width > 0 && height > 0) monitor.style.aspectRatio = width + ' / ' + height;
  }
  function fitVideo() {
    if (!source || !player.videoWidth || !player.videoHeight) return;
    videoRatioKnown = true;
    fit(player.videoWidth, player.videoHeight);
  }
  player.addEventListener('loadedmetadata', fitVideo);
  player.addEventListener('resize', fitVideo);
  still.addEventListener('load', () => {
    if (source && !videoRatioKnown) fit(still.naturalWidth, still.naturalHeight);
  });
  let source = null, duration = 0, position = 0, offset = 0, serial = 0;
  let playing = false, dragging = false, hasPicture = true;
  let clip = null;
  const first = () => clip ? clip.start : 0;
  const last = () => clip ? clip.end : duration;
  const clock = value => {
    const s = Math.max(0, Math.floor(value || 0));
    const minutes = Math.floor(s / 60);
    return (minutes >= 60 ? Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') : minutes) +
      ':' + String(s % 60).padStart(2, '0');
  };
  function render() {
    seek.disabled = !duration;
    seek.min = first();
    seek.max = last() || 1;
    if (!dragging) seek.value = position;
    const shownPosition = Math.max(0, (dragging ? seek.valueAsNumber : position) - first());
    id('position').textContent = clock(shownPosition);
    id('total').textContent = clip ? clock(clip.end - clip.start) : duration ? clock(duration) : 'Unknown';
    seek.setAttribute('aria-valuetext', clock(Math.max(0, seek.valueAsNumber - first())));
    play.textContent = playing ? 'Ⅱ' : '▶';
    play.setAttribute('aria-label', playing ? 'Pause preview' : 'Play preview');
  }
  function stopStream() {
    serial++;
    playing = false;
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  function frame() {
    if (!source || !hasPicture) { still.hidden = true; return; }
    const at = duration ? Math.min(position, Math.max(0, duration - 0.15)) : position;
    still.hidden = false;
    still.src = source.url + '?frame=1&t=' + at;
  }
  function pause() {
    if (!playing) return;
    position = offset + (player.currentTime || 0);
    stopStream();
    id('previewHint').textContent = '';
    frame();
    render();
  }
  function start() {
    if (!source) return;
    stopStream();
    if (position < first() || (last() && position >= last() - 0.04)) position = first();
    offset = position;
    const generation = serial;
    playing = true;
    id('previewHint').textContent = 'Loading preview…';
    player.src = source.url + '?t=' + offset + '&play=' + generation;
    render();
    player.play().catch(() => {
      if (generation !== serial || !playing) return;
      stopStream();
      id('previewHint').textContent = 'Preview could not play. Press Play to retry.';
      render();
    });
  }
  function jump(value) {
    if (!Number.isFinite(value) || !source) return;
    position = Math.max(first(), last() ? Math.min(last(), value) : value);
    if (playing && (!last() || position < last() - 0.04)) start();
    else { stopStream(); id('previewHint').textContent = ''; frame(); render(); }
  }
  play.addEventListener('click', () => playing ? pause() : start());
  id('preview').querySelector('.monitor').addEventListener('click', () => play.click());
  seek.addEventListener('input', () => { dragging = true; render(); });
  seek.addEventListener('change', () => { dragging = false; jump(seek.valueAsNumber); });
  player.addEventListener('playing', () => {
    if (!playing || !player.getAttribute('src')) return;
    still.hidden = true;
    id('previewHint').textContent = '';
  });
  player.addEventListener('timeupdate', () => {
    if (!playing || !player.currentSrc || !player.getAttribute('src')) return;
    position = offset + player.currentTime;
    if (clip && position >= clip.end) {
      position = clip.end;
      stopStream();
      frame();
    }
    if (duration) position = Math.min(duration, position);
    render();
  });
  player.addEventListener('ended', () => {
    if (!playing) return;
    position = duration || offset + player.currentTime;
    playing = false;
    render();
  });
  player.addEventListener('error', () => {
    if (!playing || !player.getAttribute('src') || !player.error) return;
    stopStream();
    id('previewHint').textContent = 'Preview interrupted. Press Play to retry.';
    render();
  });
  still.addEventListener('error', () => {
    if (!source) return;
    if (still.src.indexOf(source.url + '?') !== 0 && hasPicture) frame();
    else still.hidden = true;
  });
  function clear() {
    stopStream();
    if (source) source.close();
    source = null;
    videoRatioKnown = false;
    monitor.style.aspectRatio = '16 / 9';
    duration = position = offset = 0;
    clip = null;
    dragging = false;
    still.removeAttribute('src');
    still.hidden = true;
    id('previewHint').textContent = '';
    id('preview').hidden = true;
    render();
  }
  return {
    clear, jump, pause, time: () => position,
    setRange(value) {
      const next = value && Number.isFinite(value.start) && Number.isFinite(value.end) && value.start >= 0 && value.end > value.start ? value : null;
      if (clip && next && clip.start === next.start && clip.end === next.end) return;
      if (!clip && !next) return;
      clip = next;
      if (source && (position < first() || (last() && position >= last()))) jump(first());
      else render();
    },
    setDuration(value) { duration = value; render(); },
    show(info, service) {
      clear();
      source = service;
      duration = Number(info.duration) || 0;
      const video = (info.requested_formats || []).find(format => format.width > 0 && format.height > 0) || info;
      fit(video.width, video.height);
      videoRatioKnown = video.width > 0 && video.height > 0;
      hasPicture = info.vcodec !== 'none' || !!(info.requested_formats || []).find(f => f.vcodec && f.vcodec !== 'none');
      id('sourceTitle').textContent = info.title || 'Source preview';
      id('sourceTitle').title = id('sourceTitle').textContent;
      id('preview').hidden = false;
      if (hasPicture && /^https?:\/\//i.test(info.thumbnail || '')) { still.hidden = false; still.src = info.thumbnail; }
      else if (hasPicture) frame();
      else id('previewHint').textContent = 'Audio source';
      render();
    }
  };
}
