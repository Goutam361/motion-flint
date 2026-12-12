'use strict';

(function () {
  const current = '2.4.1';
  const repository = 'Goutam361/motion-flint';
  const https = require('https');
  const check = document.getElementById('checkUpdates');
  const status = document.getElementById('updateStatus');
  const download = document.getElementById('downloadUpdate');
  let releaseUrl = '';
  function newer(version) {
    if (!/^v?\d+\.\d+\.\d+$/.test(version)) return false;
    const next = version.replace(/^v/, '').split('.').map(Number);
    const installed = current.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if (next[i] !== installed[i]) return next[i] > installed[i];
    }
    return false;
  }
  function getRelease() {
    return new Promise((resolve, reject) => {
      const request = https.get('https://api.github.com/repos/' + repository + '/releases/latest', {
        headers: { 'User-Agent': 'Motion-Flint/' + current, 'Accept': 'application/vnd.github+json' }
      }, response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          body += chunk;
          if (body.length > 1048576) response.destroy(new Error('Update response too large.'));
        });
        response.on('error', reject);
        response.on('end', () => {
          if (response.statusCode === 404) return resolve(null);
          if (response.statusCode !== 200) return reject(new Error('Update service unavailable.'));
          try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
        });
      });
      request.setTimeout(12000, () => request.destroy(new Error('Update check timed out.')));
      request.on('error', reject);
    });
  }
  async function refresh(manual) {
    if (check.disabled) return;
    check.disabled = true;
    if (manual) status.textContent = 'Checking…';
    try {
      const release = await getRelease();
      if (release && !release.prerelease && !release.draft && newer(release.tag_name)) {
        const expected = 'https://github.com/' + repository + '/releases/tag/';
        if (typeof release.html_url !== 'string' || !release.html_url.startsWith(expected))
          throw new Error('Invalid release link.');
        releaseUrl = release.html_url;
        download.hidden = false;
        status.textContent = 'Update available · ' + release.tag_name;
      } else {
        download.hidden = true;
        releaseUrl = '';
        status.textContent = manual ? 'You have the latest version · v' + current : 'v' + current;
      }
    } catch (_) {
      if (!releaseUrl) status.textContent = manual ? 'Could not check. Try again when online.' : 'v' + current;
    } finally { check.disabled = false; }
  }
  check.addEventListener('click', () => refresh(true));
  download.addEventListener('click', () => {
    if (releaseUrl) new CSInterface().openURLInDefaultBrowser(releaseUrl);
  });
  status.textContent = 'v' + current;
  const timer = setTimeout(() => refresh(false), 2500);
  const interval = setInterval(() => refresh(false), 6 * 60 * 60 * 1000);
  window.addEventListener('unload', () => { clearTimeout(timer); clearInterval(interval); });
}());
