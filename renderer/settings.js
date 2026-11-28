(function settingsTab() {
  const $ = (id) => document.getElementById(id);

  const BADGES = {
    idle: ['idle', 'Not checked'],
    checking: ['idle', 'Checking…'],
    none: ['ok', 'Up to date'],
    available: ['warn', 'Update available'],
    downloading: ['idle', 'Updating…'],
    downloaded: ['ok', 'Installing…'],
    error: ['error', 'Update failed'],
    unavailable: ['warn', 'Not available'],
  };

  let promptedVersion = null; // so the hourly background check doesn't nag about the same version
  let dialogOpen = false;

  function setBadge(level, text) {
    const el = $('updStatus');
    el.className = `badge badge-${level}`;
    el.querySelector('span').textContent = text;
  }

  // ---------- confirmation dialog ----------
  function openDialog(st) {
    dialogOpen = true;
    $('updateDialog').classList.remove('hidden');
    renderDialog(st);
  }

  function closeDialog() {
    dialogOpen = false;
    $('updateDialog').classList.add('hidden');
  }

  function renderDialog(st) {
    const state = st.state;
    const working = state === 'downloading' || state === 'downloaded';
    $('updDlgTitle').textContent = working ? 'Updating…' : 'Update available';
    $('updDlgVersions').innerHTML = `Version <strong class="mono">${esc(st.newVersion || '')}</strong> is available. You have <strong class="mono">${esc(st.version || '')}</strong>.`;
    const notes = (st.notes || '').trim();
    $('updDlgNotes').textContent = notes || 'No release notes were provided for this version.';

    $('updDlgTrack').classList.toggle('hidden', !working);
    $('updDlgFill').style.width = `${state === 'downloaded' ? 100 : st.percent || 0}%`;
    $('updDlgQuestion').classList.toggle('hidden', working || state === 'error');
    $('updDlgYes').classList.toggle('hidden', working || state === 'error');
    $('updDlgLater').classList.toggle('hidden', working);
    $('updDlgLater').textContent = state === 'error' ? 'Close' : 'Later';

    const messages = {
      downloading: `Downloading… ${st.percent || 0}%`,
      downloaded: 'Download complete. Restarting to finish the update…',
      error: st.message || 'The update could not be completed.',
    };
    $('updDlgMessage').textContent = messages[state] || '';
  }

  // ---------- settings card + sidebar chip ----------
  function render(st) {
    const state = st.state || 'idle';
    const [level, text] = BADGES[state] || BADGES.idle;
    setBadge(level, state === 'downloading' ? `Updating ${st.percent || 0}%` : text);

    const busy = ['checking', 'downloading', 'downloaded'].includes(state);
    $('updCheckBtn').disabled = busy;
    $('updDownloadBtn').classList.toggle('hidden', state !== 'available');
    $('updInstallBtn').classList.add('hidden');
    $('updProgressTrack').classList.add('hidden');

    const showNew = (state === 'available' || state === 'downloading' || state === 'downloaded') && st.newVersion;
    $('updNewWrap').classList.toggle('hidden', !showNew);
    $('updNew').textContent = st.newVersion || '';

    const messages = {
      none: `You’re on the latest version (${st.version}).`,
      available: `Version ${st.newVersion} is available.`,
      downloading: 'Downloading the update…',
      downloaded: 'Installing the update…',
      checking: 'Checking for updates…',
    };
    // Background failures stay quiet; a failure after the user clicked Check is shown.
    $('updMessage').textContent = state === 'error' && !st.manual ? '' : (st.message || messages[state] || '');

    if (st.checkedAt) $('updLast').textContent = new Date(st.checkedAt).toLocaleString();

    const chip = $('updateChip');
    const showChip = state === 'available';
    chip.classList.toggle('hidden', !showChip);
    if (showChip) chip.textContent = `Update ${st.newVersion || ''} available`;

    // Ask for confirmation when an update is found: always after a manual check,
    // and once per version for background checks.
    if (state === 'available' && !dialogOpen && (st.manual || promptedVersion !== st.newVersion)) {
      promptedVersion = st.newVersion;
      openDialog(st);
    } else if (dialogOpen) {
      if (['available', 'downloading', 'downloaded', 'error'].includes(state)) renderDialog(st);
      else closeDialog();
    }
  }

  // ---------- optional Fing Local API ----------
  function fingBadge(level, text) {
    const el = $('fingStatus');
    el.className = `badge badge-${level}`;
    el.querySelector('span').textContent = text;
  }
  async function initFing(settings) {
    $('fingHost').value = settings.fingHost || '';
    $('fingPort').value = settings.fingPort || '';
    $('fingKey').placeholder = settings.fingKeySet ? 'Saved (leave empty to keep)' : 'From Fing > Local API';
    if (settings.fingHost && settings.fingKeySet) fingBadge('idle', 'Set up');
    $('fingSave').addEventListener('click', async () => {
      const host = $('fingHost').value.trim() || '127.0.0.1';
      $('fingHost').value = host;
      await window.api.fing.set({ host, port: $('fingPort').value || 49090, key: $('fingKey').value });
      $('fingKey').value = '';
      $('fingKey').placeholder = 'Saved (leave empty to keep)';
      $('fingMessage').textContent = 'Testing\u2026';
      const r = await window.api.fing.test();
      if (r.success) { fingBadge('ok', 'Connected'); $('fingMessage').textContent = `Connected \u2014 Fing knows ${r.count} device${r.count === 1 ? '' : 's'} on this network.`; }
      else { fingBadge('error', 'Not connected'); $('fingMessage').textContent = r.error; }
    });
    $('fingClear').addEventListener('click', async () => {
      await window.api.fing.set({ host: '', port: 49090, key: '' });
      $('fingHost').value = ''; $('fingPort').value = ''; $('fingKey').value = '';
      $('fingKey').placeholder = 'From Fing > Local API';
      fingBadge('idle', 'Not set up');
      $('fingMessage').textContent = 'Fing removed.';
    });
  }

  async function init() {
    const info = await window.api.app.info();
    $('appVersion').textContent = `v${info.version}`;
    $('updVersion').textContent = info.version;

    const settings = await window.api.settings.get();
    initFing(settings);
    $('updAuto').checked = settings.autoCheckUpdates !== false;
    $('updAuto').addEventListener('change', () => window.api.settings.set({ autoCheckUpdates: $('updAuto').checked }));

    $('updCheckBtn').addEventListener('click', async () => {
      render({ state: 'checking', version: info.version });
      render(await window.api.updater.check());
    });
    $('updDownloadBtn').addEventListener('click', async () => openDialog(await window.api.updater.status()));
    $('updateChip').addEventListener('click', async () => openDialog(await window.api.updater.status()));
    $('updDlgYes').addEventListener('click', () => { window.api.updater.download(); });
    $('updDlgLater').addEventListener('click', closeDialog);

    window.api.updater.onStatus(render);
    render(await window.api.updater.status());
  }

  window.SettingsTab = { init };
}());
