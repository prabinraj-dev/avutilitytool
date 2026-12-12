(function controlTab() {
  const $ = (id) => document.getElementById(id);

  const emptyCommand = () => ({
    payload: '', encoding: 'ascii', delimiter: 'crlf', delimiterCustom: '', delimiterEncoding: 'text',
  });
  const SINGLE_KEYS = ['powerOn', 'powerOff', 'volumeUp', 'volumeDown', 'mute', 'volumeSet'];
  const KEY_LABELS = {
    powerOn: 'Power on',
    powerOff: 'Power off',
    volumeUp: 'Volume up',
    volumeDown: 'Volume down',
    mute: 'Mute toggle',
    volumeSet: 'Volume set from slider \u2014 use {value} in the payload',
  };
  // static button id -> mapping key
  const BUTTONS = {
    powerOnBtn: 'powerOn', powerOffBtn: 'powerOff', volUpBtn: 'volumeUp', volDownBtn: 'volumeDown', muteBtn: 'mute',
  };
  const FEEDBACK = {
    powerOn: 'Power on sent', powerOff: 'Power off sent', volumeUp: 'Volume up sent', volumeDown: 'Volume down sent', mute: 'Mute sent',
  };

  const DEFAULT_LABELS = { powerOn: 'Power on', powerOff: 'Power off', mute: 'Mute' };
  const RENAMEABLE = Object.keys(DEFAULT_LABELS);
  const DEFAULT_SOURCES = ['HDMI 1', 'HDMI 2', 'HDMI 3', 'PC', 'Wireless Display', 'USB-C'];
  const DEFAULT_CUSTOM_COUNT = 12;

  const defaultMapping = () => ({
    powerOn: { label: DEFAULT_LABELS.powerOn, ...emptyCommand() },
    powerOff: { label: DEFAULT_LABELS.powerOff, ...emptyCommand() },
    volumeUp: emptyCommand(),
    volumeDown: emptyCommand(),
    mute: { label: DEFAULT_LABELS.mute, ...emptyCommand() },
    volumeSet: emptyCommand(),
    sources: DEFAULT_SOURCES.map((label) => ({ label, ...emptyCommand() })),
    custom: Array.from({ length: DEFAULT_CUSTOM_COUNT }, (_, i) => ({ label: `Button ${i + 1}`, ...emptyCommand() })),
  });

  // Mappings saved by older versions lack newer keys -- fill in anything missing.
  function normalizeMapping(saved) {
    const out = defaultMapping();
    if (!saved) return out;
    SINGLE_KEYS.forEach((k) => { out[k] = { ...out[k], ...(saved[k] || {}) }; });
    RENAMEABLE.forEach((k) => { if (!out[k].label || !out[k].label.trim()) out[k].label = DEFAULT_LABELS[k]; });
    if (Array.isArray(saved.sources)) {
      out.sources = saved.sources.map((s) => ({ label: 'Source', ...emptyCommand(), ...s }));
    }
    if (Array.isArray(saved.custom)) {
      out.custom = saved.custom.map((s) => ({ label: 'Button', ...emptyCommand(), ...s }));
    }
    return out;
  }

  let currentDeviceId = null;
  let currentRoom = null; // room name when a room is selected (room mode)
  let currentMapping = defaultMapping();
  let deviceSignature = '';
  let editMode = false;
  const TARGET_KEY = 'avcs.controlTarget';

  // Room buttons hold a list of steps: { deviceId, payload, encoding, delimiter, ..., delayMs }.
  const defaultRoomMapping = () => ({
    powerOn: { label: DEFAULT_LABELS.powerOn, steps: [] },
    powerOff: { label: DEFAULT_LABELS.powerOff, steps: [] },
    volumeUp: { steps: [] },
    volumeDown: { steps: [] },
    mute: { label: DEFAULT_LABELS.mute, steps: [] },
    volumeSet: { steps: [] },
    sources: DEFAULT_SOURCES.map((label) => ({ label, steps: [] })),
    custom: Array.from({ length: DEFAULT_CUSTOM_COUNT }, (_, i) => ({ label: `Button ${i + 1}`, steps: [] })),
  });
  function normalizeRoomMapping(saved) {
    const out = defaultRoomMapping();
    if (!saved) return out;
    const fix = (b, base) => ({ ...base, ...(b || {}), steps: Array.isArray(b && b.steps) ? b.steps : [] });
    SINGLE_KEYS.forEach((k) => { out[k] = fix(saved[k], out[k]); });
    RENAMEABLE.forEach((k) => { if (!out[k].label || !out[k].label.trim()) out[k].label = DEFAULT_LABELS[k]; });
    if (Array.isArray(saved.sources)) out.sources = saved.sources.map((b) => fix(b, { label: 'Source' }));
    if (Array.isArray(saved.custom)) out.custom = saved.custom.map((b) => fix(b, { label: 'Button' }));
    return out;
  }

  const hasTarget = () => !!(currentDeviceId || currentRoom);
  const roomDevices = () => AppState.devices.filter((d) => currentRoom && d.room === currentRoom);
  const stepReady = (st) => !!(st && st.deviceId && st.payload && String(st.payload).trim());
  const hasCommand = (cmd) => (currentRoom
    ? !!(cmd && Array.isArray(cmd.steps) && cmd.steps.some(stepReady))
    : !!(cmd && cmd.payload && cmd.payload.trim()));

  function showFeedback(message, isError) {
    const el = $('controlFeedback');
    el.textContent = message;
    el.className = `control-feedback ${isError ? 'is-error' : 'is-ok'} show`;
    clearTimeout(showFeedback.timer);
    showFeedback.timer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Runs a room button: each step goes to its own device, in order, with its delay after it.
  async function runSteps(steps, name, value) {
    const ready = steps.filter(stepReady);
    if (!ready.length) { showFeedback('No steps saved for this button yet', true); return { sent: 0, failed: [] }; }
    const failed = [];
    for (let i = 0; i < ready.length; i += 1) {
      const st = ready[i];
      const device = AppState.devices.find((d) => d.id === st.deviceId);
      if (ready.length > 1) showFeedback(`${name}: sending ${i + 1} of ${ready.length}${device ? ` (${device.name})` : ''}\u2026`, false);
      if (!device) { failed.push('a removed device'); continue; }
      const command = value === undefined ? st : { ...st, payload: String(st.payload).replace(/\{value\}/g, value) };
      // eslint-disable-next-line no-await-in-loop
      const r = await window.api.control.trigger(st.deviceId, command);
      if (!r.success) failed.push(`${device.name}: ${r.error || 'failed'}`);
      const delay = Math.min(60000, Math.max(0, Number(st.delayMs) || 0));
      // eslint-disable-next-line no-await-in-loop
      if (delay && i < ready.length - 1) await wait(delay);
    }
    const sent = ready.length - failed.length;
    if (!failed.length) showFeedback(`${name}: ${sent === 1 ? 'command sent' : `${sent} commands sent`}`, false);
    else showFeedback(`${name}: ${sent} of ${ready.length} sent \u2014 ${failed.join('; ')}`, true);
    return { sent, failed };
  }

  async function sendCommand(command, successLabel, value) {
    if (!hasTarget()) { showFeedback('Select a room or device first', true); return; }
    if (!hasCommand(command)) { showFeedback('No command saved for this button yet', true); return; }
    if (currentRoom) { await runSteps(command.steps, command.label || successLabel.replace(/ sent$/, ''), value); return; }
    const payload = value === undefined ? command : { ...command, payload: command.payload.replace(/\{value\}/g, value) };
    const result = await window.api.control.trigger(currentDeviceId, payload);
    if (result.success) showFeedback(successLabel, false);
    else showFeedback(result.error || 'Send failed', true);
  }

  // A button either sends its command or, in edit mode / when it has no command yet,
  // opens its editor. Right-click always opens the editor.
  // ref: { kind: 'key', key } | { kind: 'sources' | 'custom', index }
  function getCommand(ref) {
    return ref.kind === 'key' ? currentMapping[ref.key] : currentMapping[ref.kind][ref.index];
  }

  function activate(ref, successLabel) {
    if (!hasTarget()) { showFeedback('Select a room or device first', true); return; }
    const command = getCommand(ref);
    if (editMode || !hasCommand(command)) { openButtonEditor(ref); return; }
    sendCommand(command, successLabel);
  }

  // ---------- button colours ----------
  const COLORS = [
    ['', 'Default'], ['#2f6df0', 'Blue'], ['#0ea5e9', 'Sky'], ['#14b8a6', 'Teal'], ['#22a35a', 'Green'], ['#eab308', 'Yellow'],
    ['#f97316', 'Orange'], ['#dc2626', 'Red'], ['#db2777', 'Pink'], ['#7c3aed', 'Purple'], ['#64748b', 'Grey'], ['#111827', 'Black'],
  ];
  const validColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toLowerCase() : '');
  // Black or white text, whichever reads better on the chosen colour.
  function textOn(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return (1.05) / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#0b1220';
  }
  function colorStyle(command) {
    const c = validColor(command && command.color);
    return c ? `--btn-color:${c};--btn-text:${textOn(c)}` : '';
  }
  function applyColor(el, command) {
    const style = colorStyle(command);
    el.classList.toggle('has-color', !!style);
    el.style.cssText = style;
  }

  // ---------- rendering ----------
  function renderList(kind, wrapId, emptyText, feedback) {
    const wrap = $(wrapId);
    const enabled = hasTarget();
    const items = currentMapping[kind];
    const buttons = items.map((s, i) => `
      <button type="button" class="btn btn-source ${hasCommand(s) ? '' : 'is-unmapped'} ${colorStyle(s) ? 'has-color' : ''}" style="${colorStyle(s)}" data-index="${i}" title="Right-click to edit" ${enabled ? '' : 'disabled'}>${esc(s.label)}</button>
    `).join('');
    const add = `<button type="button" class="btn btn-ghost btn-add" ${enabled ? '' : 'disabled'}>+ Add button</button>`;
    wrap.innerHTML = (items.length ? buttons : `<p class="empty-hint">${emptyText}</p>`) + add;
    wrap.querySelectorAll('.btn-source').forEach((btn) => {
      const ref = { kind, index: Number(btn.dataset.index) };
      btn.addEventListener('click', () => activate(ref, feedback(currentMapping[kind][ref.index].label)));
      btn.addEventListener('contextmenu', (e) => { e.preventDefault(); if (hasTarget()) openButtonEditor(ref); });
    });
    wrap.querySelector('.btn-add').addEventListener('click', async () => {
      const label = kind === 'sources' ? `Source ${items.length + 1}` : `Button ${items.length + 1}`;
      items.push(currentRoom ? { label, steps: [] } : { label, ...emptyCommand() });
      await saveMapping();
      openButtonEditor({ kind, index: items.length - 1 });
    });
  }

  function renderControls() {
    const enabled = hasTarget();
    Object.entries(BUTTONS).forEach(([id, key]) => {
      const btn = $(id);
      btn.disabled = !enabled;
      btn.classList.toggle('is-unmapped', !hasCommand(currentMapping[key]));
      if (RENAMEABLE.includes(key)) btn.textContent = currentMapping[key].label || DEFAULT_LABELS[key];
      applyColor(btn, currentMapping[key]);
    });
    $('volSlider').disabled = !enabled;
    $('volSlider').classList.toggle('is-unmapped', !hasCommand(currentMapping.volumeSet));
    $('openMappingBtn').disabled = !enabled;
    $('openMappingBtn').classList.toggle('hidden', !!currentRoom);
    $('tab-control').classList.toggle('is-room', !!currentRoom);
    renderRoomBar();
    $('editModeBtn').disabled = !enabled;
    $('editModeBtn').setAttribute('aria-pressed', String(editMode));
    $('editModeBtn').textContent = editMode ? 'Done editing' : 'Edit buttons';
    $('tab-control').classList.toggle('is-editing', editMode);
    $('controlEmpty').classList.toggle('hidden', enabled);
    renderList('sources', 'sourceButtons', 'No sources yet.', (label) => `Switched to ${label}`);
    renderList('custom', 'customButtons', 'No custom buttons yet.', (label) => `${label} sent`);
  }

  async function saveMapping() {
    if (currentRoom) await window.api.rooms.set(currentRoom, currentMapping);
    else if (currentDeviceId) await window.api.mappings.set(currentDeviceId, currentMapping);
    else return;
    renderControls();
  }

  // Room mode: the room's devices with their status, under the toolbar.
  function renderRoomBar() {
    const bar = $('roomBar');
    if (!currentRoom) { bar.classList.add('hidden'); return; }
    const list = roomDevices();
    bar.classList.remove('hidden');
    bar.innerHTML = list.length
      ? `<span class="info-sub">In ${esc(currentRoom)}:</span>${list.map((d) => `<span class="room-dev"><span class="status-dot ${{ online: 'dot-online', offline: 'dot-offline', unresponsive: 'dot-unresponsive' }[d.status] || 'dot-unknown'}"></span>${esc(d.name)}</span>`).join('')}`
      : `<span class="info-sub">No devices in ${esc(currentRoom)} yet. Set a device\u2019s Room on the Devices page; steps can still use any device.</span>`;
  }

  function updateStatusBadge(devices) {
    const badge = $('controlStatus');
    if (currentRoom) {
      const list = devices.filter((d) => d.room === currentRoom);
      const online = list.filter((d) => d.status === 'online').length;
      const level = !list.length ? 'idle' : online === list.length ? 'ok' : online ? 'warn' : 'error';
      badge.className = `badge badge-${level}`;
      badge.querySelector('span').textContent = list.length ? `${online} of ${list.length} online` : 'No devices';
      return;
    }
    const device = devices.find((d) => d.id === currentDeviceId);
    const levels = {
      online: ['ok', 'Online'], unresponsive: ['warn', 'Unresponsive'], offline: ['error', 'Offline'],
    };
    const [level, text] = !device ? ['idle', 'No device'] : (levels[device.status] || ['idle', 'Checking\u2026']);
    badge.className = `badge badge-${level}`;
    badge.querySelector('span').textContent = text;
  }

  // ---------- room / device list + loading ----------
  async function loadTarget(value) {
    const isRoom = !!value && value.startsWith('room:');
    currentRoom = isRoom ? value.slice(5) : null;
    currentDeviceId = !isRoom && value ? value.replace(/^dev:/, '') : null;
    currentMapping = currentRoom ? defaultRoomMapping() : defaultMapping();
    try { localStorage.setItem(TARGET_KEY, value || ''); } catch (e) { /* not kept */ }
    renderControls(); // show the layout immediately
    updateStatusBadge(AppState.devices);
    if (!value) return;
    const key = value;
    const saved = currentRoom ? await window.api.rooms.get(currentRoom) : await window.api.mappings.get(currentDeviceId);
    if (key !== currentValue()) return; // switched while loading
    currentMapping = currentRoom ? normalizeRoomMapping(saved) : normalizeMapping(saved);
    renderControls();
  }
  // kept for callers that load a device directly
  const loadMapping = (deviceId) => loadTarget(deviceId ? `dev:${deviceId}` : '');
  const currentValue = () => (currentRoom ? `room:${currentRoom}` : currentDeviceId ? `dev:${currentDeviceId}` : '');

  function syncDevices(devices) {
    const select = $('controlDevice');
    const rooms = AppState.rooms || [];
    // Only rebuild the dropdown when the list really changed, so a heartbeat
    // status tick never closes a dropdown the user has open.
    const signature = `${rooms.join('|')}#${devices.map((d) => `${d.id}|${d.name}|${d.ip}|${d.port}|${d.room}`).join(';')}`;
    if (signature !== deviceSignature) {
      deviceSignature = signature;
      if (!devices.length && !rooms.length) {
        select.innerHTML = '<option value="">No devices yet</option>';
        select.disabled = true;
      } else {
        select.disabled = false;
        const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
        select.innerHTML = (rooms.length ? `<optgroup label="Rooms">${rooms.map((r) => opt(`room:${r}`, `${r} (${devices.filter((d) => d.room === r).length === 1 ? '1 device' : `${devices.filter((d) => d.room === r).length} devices`})`)).join('')}</optgroup>` : '')
          + (devices.length ? `<optgroup label="Single device">${devices.map((d) => opt(`dev:${d.id}`, `${d.name} (${d.ip}${d.port ? `:${d.port}` : ', no port yet'})`)).join('')}</optgroup>` : '');
        let wanted = currentValue();
        if (!wanted) { try { wanted = localStorage.getItem(TARGET_KEY) || ''; } catch (e) { wanted = ''; } }
        if ([...select.options].some((o) => o.value === wanted)) select.value = wanted;
      }
    }
    const value = select.value || '';
    if (value !== currentValue()) loadTarget(value);
    else renderRoomBar();
    updateStatusBadge(devices);
  }

  // ---------- mapping editor ----------
  function commandFields(prefix, command, labelHtml) {
    const opt = (value, label, current) => `<option value="${value}" ${current === value ? 'selected' : ''}>${label}</option>`;
    return `
      <div class="mapping-row">
        ${labelHtml || ''}
        <label>Payload<input type="text" name="${prefix}_payload" value="${esc(command.payload)}" /></label>
        <label>Encoding
          <select name="${prefix}_encoding">
            ${opt('ascii', 'ASCII', command.encoding)}${opt('utf8', 'UTF-8', command.encoding)}${opt('hex', 'Hex', command.encoding)}
          </select>
        </label>
        <label>Delimiter
          <select name="${prefix}_delimiter">
            ${opt('none', 'None', command.delimiter)}${opt('cr', 'CR', command.delimiter)}${opt('lf', 'LF', command.delimiter)}${opt('crlf', 'CRLF', command.delimiter)}${opt('custom', 'Custom', command.delimiter)}
          </select>
        </label>
        <label>Custom delimiter<input type="text" name="${prefix}_delimiterCustom" value="${esc(command.delimiterCustom)}" /></label>
        <label>Custom is
          <select name="${prefix}_delimiterEncoding">
            ${opt('text', 'Text', command.delimiterEncoding)}${opt('hex', 'Hex', command.delimiterEncoding)}
          </select>
        </label>
      </div>`;
  }

  function groupHtml(draft, keys, title) {
    return `<h3>${title}</h3>${keys.map((k) => `
      ${RENAMEABLE.includes(k) ? `<label class="mapping-name">Button name (${esc(KEY_LABELS[k])})<input type="text" name="${k}_label" value="${esc(draft[k].label || '')}" /></label>` : ''}
      ${commandFields(k, draft[k], `<span class="mapping-label">${esc(KEY_LABELS[k])}</span>`)}`).join('')}`;
  }

  function listHtml(draft, kind, title, noun) {
    return `<h3>${title} <button type="button" class="btn btn-ghost btn-sm add-row" data-kind="${kind}">+ Add ${noun}</button></h3>
      ${draft[kind].map((s, i) => `
        <div class="mapping-row-wrap">
          <label>Button name<input type="text" name="${kind}_${i}_label" value="${esc(s.label)}" /></label>
          ${commandFields(`${kind}_${i}`, s)}
          <button type="button" class="btn btn-ghost btn-sm remove-row" data-kind="${kind}" data-index="${i}">Remove ${noun}</button>
        </div>`).join('')}`;
  }

  function buildModalHtml(draft) {
    return `
      <div class="modal-backdrop">
        <div class="modal" role="dialog" aria-label="Command mapping">
          <div class="modal-header">
            <h2>Command mapping</h2>
            <button type="button" class="modal-close btn btn-ghost btn-sm">Close</button>
          </div>
          <form id="mappingForm" class="modal-body">
            ${groupHtml(draft, ['powerOn', 'powerOff'], 'Power')}
            ${groupHtml(draft, ['volumeUp', 'volumeDown', 'mute', 'volumeSet'], 'Volume &amp; mute')}
            ${listHtml(draft, 'sources', 'Sources', 'source')}
            ${listHtml(draft, 'custom', 'Custom buttons', 'button')}
            <div class="modal-actions"><button type="submit" class="btn btn-primary">Save mapping</button></div>
          </form>
        </div>
      </div>`;
  }

  function readCommand(form, prefix) {
    return {
      payload: form.elements[`${prefix}_payload`].value,
      encoding: form.elements[`${prefix}_encoding`].value,
      delimiter: form.elements[`${prefix}_delimiter`].value,
      delimiterCustom: form.elements[`${prefix}_delimiterCustom`].value,
      delimiterEncoding: form.elements[`${prefix}_delimiterEncoding`].value,
    };
  }

  // Copies what's typed in the form into the draft (so adding/removing a row
  // never throws away edits you haven't saved yet).
  function collect(form, draft) {
    SINGLE_KEYS.forEach((k) => {
      draft[k] = { ...draft[k], ...readCommand(form, k) };
      if (RENAMEABLE.includes(k)) draft[k].label = form.elements[`${k}_label`].value.trim() || DEFAULT_LABELS[k];
    });
    ['sources', 'custom'].forEach((kind) => {
      draft[kind].forEach((s, i) => {
        s.label = form.elements[`${kind}_${i}_label`].value.trim() || `${kind === 'sources' ? 'Source' : 'Button'} ${i + 1}`;
        Object.assign(s, readCommand(form, `${kind}_${i}`));
      });
    });
  }

  function closeModal() {
    $('modalRoot').innerHTML = '';
    document.removeEventListener('keydown', onEsc);
  }
  function onEsc(e) { if (e.key === 'Escape') closeModal(); }

  function openMappingModal(existingDraft) {
    if (!currentDeviceId) { showFeedback('Select a device first', true); return; }
    const draft = existingDraft || JSON.parse(JSON.stringify(currentMapping));
    const root = $('modalRoot');
    root.innerHTML = buildModalHtml(draft);
    document.addEventListener('keydown', onEsc);

    const form = root.querySelector('#mappingForm');
    root.querySelector('.modal-close').addEventListener('click', closeModal);
    root.querySelector('.modal-backdrop').addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('modal-backdrop')) closeModal();
    });

    root.querySelectorAll('.add-row').forEach((btn) => {
      btn.addEventListener('click', () => {
        collect(form, draft);
        const kind = btn.dataset.kind;
        draft[kind].push({ label: kind === 'sources' ? 'New source' : 'New button', ...emptyCommand() });
        openMappingModal(draft);
      });
    });
    root.querySelectorAll('.remove-row').forEach((btn) => {
      btn.addEventListener('click', () => {
        collect(form, draft);
        draft[btn.dataset.kind].splice(Number(btn.dataset.index), 1);
        openMappingModal(draft);
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      collect(form, draft);
      await window.api.mappings.set(currentDeviceId, draft);
      currentMapping = draft;
      renderControls();
      closeModal();
      showFeedback('Mapping saved', false);
    });
  }

  // ---------- single-button editor (name + command, saved for the selected device) ----------
  function colorPickerHtml(current) {
    const swatches = COLORS.map(([c, name]) => `<button type="button" class="swatch${c ? '' : ' swatch-default'}" data-color="${c}" title="${name}" aria-label="${name}" aria-pressed="${String(c === current)}"${c ? ` style="background:${c}"` : ''}></button>`).join('');
    return `
      <div class="color-field">
        <span class="color-label">Button colour</span>
        <div class="swatches">${swatches}<label class="swatch-custom" title="Pick any colour"><input type="color" id="colorCustom" value="${current || '#2f6df0'}" aria-label="Custom colour" /><span>Custom</span></label></div>
        <div class="color-preview-row"><span class="dt-hint">Preview</span><button type="button" class="btn btn-source color-preview" id="colorPreview" tabindex="-1"></button></div>
      </div>`;
  }

  function openButtonEditor(ref) {
    if (currentRoom) { openRoomButtonEditor(ref); return; }
    if (!currentDeviceId) { showFeedback('Select a room or device first', true); return; }
    const deviceId = currentDeviceId;
    const command = getCommand(ref);
    const isList = ref.kind !== 'key';
    const canRename = isList || RENAMEABLE.includes(ref.key);
    const device = AppState.devices.find((d) => d.id === deviceId);
    const title = canRename ? (command.label || 'Button') : KEY_LABELS[ref.key];
    const canColor = !(ref.kind === 'key' && ref.key === 'volumeSet');
    const root = $('modalRoot');
    root.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal modal-narrow" role="dialog" aria-label="Edit button">
          <div class="modal-header">
            <h2>Edit button \u2014 ${esc(title)}</h2>
            <button type="button" class="modal-close btn btn-ghost btn-sm">Close</button>
          </div>
          <form id="buttonForm" class="modal-body">
            <p class="dt-hint">Saved for <strong>${esc(device ? device.name : 'this device')}</strong> only. Other devices keep their own names and commands.</p>
            ${canRename ? `<label>Button name<input type="text" name="btn_label" value="${esc(command.label || '')}" maxlength="40" /></label>` : ''}
            ${canColor ? colorPickerHtml(validColor(command.color)) : ''}
            ${commandFields('btn', command)}
            ${ref.kind === 'key' && ref.key === 'volumeSet' ? '<p class="dt-hint">Use <span class="mono">{value}</span> where the slider value (0\u2013100) should go.</p>' : ''}
            <div class="modal-actions modal-actions-split">
              ${isList ? '<button type="button" class="btn btn-ghost" id="buttonRemove">Remove button</button>' : '<span></span>'}
              <button type="submit" class="btn btn-primary">Save</button>
            </div>
          </form>
        </div>
      </div>`;
    document.addEventListener('keydown', onEsc);
    const form = root.querySelector('#buttonForm');
    root.querySelector('.modal-close').addEventListener('click', closeModal);
    root.querySelector('.modal-backdrop').addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('modal-backdrop')) closeModal();
    });
    const first = form.elements.btn_label || form.elements.btn_payload;
    first.focus(); first.select();

    // colour picker: swatches + custom colour, with a live preview of the button
    let chosenColor = canColor ? validColor(command.color) : '';
    const preview = root.querySelector('#colorPreview');
    const showChoice = () => {
      if (!canColor) return;
      root.querySelectorAll('.swatch').forEach((sw) => sw.setAttribute('aria-pressed', String(sw.dataset.color === chosenColor)));
      const name = form.elements.btn_label ? form.elements.btn_label.value.trim() : title;
      preview.textContent = name || title;
      applyColor(preview, { color: chosenColor });
      if (chosenColor) root.querySelector('#colorCustom').value = chosenColor;
    };
    if (canColor) {
      root.querySelectorAll('.swatch').forEach((sw) => sw.addEventListener('click', () => { chosenColor = sw.dataset.color; showChoice(); }));
      root.querySelector('#colorCustom').addEventListener('input', (e) => { chosenColor = validColor(e.target.value); showChoice(); });
      if (form.elements.btn_label) form.elements.btn_label.addEventListener('input', showChoice);
      showChoice();
    }

    if (isList) {
      root.querySelector('#buttonRemove').addEventListener('click', async () => {
        if (deviceId !== currentDeviceId) { closeModal(); return; }
        currentMapping[ref.kind].splice(ref.index, 1);
        await saveMapping();
        closeModal();
        showFeedback('Button removed', false);
      });
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (deviceId !== currentDeviceId) { closeModal(); return; }
      const target = getCommand(ref);
      Object.assign(target, readCommand(form, 'btn'));
      if (canColor) {
        if (chosenColor) target.color = chosenColor; else delete target.color;
      }
      if (canRename) {
        const fallback = isList ? (ref.kind === 'sources' ? `Source ${ref.index + 1}` : `Button ${ref.index + 1}`) : DEFAULT_LABELS[ref.key];
        target.label = form.elements.btn_label.value.trim() || fallback;
      }
      await saveMapping();
      closeModal();
      showFeedback(`Saved for ${device ? device.name : 'this device'}`, false);
    });
  }

  // ---------- room button editor: several devices, several commands, in order ----------
  // Saved buttons of a device, offered as ready-made commands for a step.
  async function savedCommandsOf(deviceId) {
    if (!deviceId) return [];
    const m = normalizeMapping(await window.api.mappings.get(deviceId));
    const out = [];
    const add = (label, c) => { if (c && c.payload && c.payload.trim()) out.push({ label, command: c }); };
    SINGLE_KEYS.forEach((k) => add(RENAMEABLE.includes(k) ? m[k].label : KEY_LABELS[k].replace(/ \u2014.*/, ''), m[k]));
    m.sources.forEach((c) => add(`Source: ${c.label}`, c));
    m.custom.forEach((c) => add(c.label, c));
    return out;
  }

  function stepHtml(st, i, count) {
    const inRoom = roomDevices();
    const others = AppState.devices.filter((d) => d.room !== currentRoom);
    const dopt = (d) => `<option value="${esc(d.id)}" ${d.id === st.deviceId ? 'selected' : ''}>${esc(d.name)} (${esc(d.ip)})</option>`;
    const missing = st.deviceId && !AppState.devices.some((d) => d.id === st.deviceId);
    return `
      <div class="step" data-step="${i}">
        <div class="step-head">
          <span class="step-num">${i + 1}</span>
          <label class="grow">Device
            <select name="s${i}_device">
              <option value="">Choose a device\u2026</option>
              ${missing ? '<option value="" selected>(device was removed)</option>' : ''}
              ${inRoom.length ? `<optgroup label="In ${esc(currentRoom)}">${inRoom.map(dopt).join('')}</optgroup>` : ''}
              ${others.length ? `<optgroup label="Other devices">${others.map(dopt).join('')}</optgroup>` : ''}
            </select>
          </label>
          <label class="grow">Use a saved command
            <select name="s${i}_saved" data-step="${i}"><option value="">\u2014 type it below, or pick one \u2014</option></select>
          </label>
          <div class="step-moves">
            <button type="button" class="btn btn-ghost btn-sm step-up" data-step="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">\u2191</button>
            <button type="button" class="btn btn-ghost btn-sm step-down" data-step="${i}" ${i === count - 1 ? 'disabled' : ''} aria-label="Move down">\u2193</button>
            <button type="button" class="btn btn-ghost btn-sm step-remove" data-step="${i}">Remove</button>
          </div>
        </div>
        ${commandFields(`s${i}`, { ...emptyCommand(), ...st })}
        <label class="step-delay">Wait after this step (ms)<input type="number" name="s${i}_delay" min="0" max="60000" step="100" value="${esc(st.delayMs || 0)}" /></label>
      </div>`;
  }

  function openRoomButtonEditor(ref, existingDraft) {
    const room = currentRoom;
    const entry = getCommand(ref);
    const isList = ref.kind !== 'key';
    const canRename = isList || RENAMEABLE.includes(ref.key);
    const canColor = !(ref.kind === 'key' && ref.key === 'volumeSet');
    const draft = existingDraft || {
      label: entry.label || '', color: validColor(entry.color), steps: JSON.parse(JSON.stringify(entry.steps || [])),
    };
    if (!draft.steps.length) draft.steps.push({ deviceId: (roomDevices()[0] || {}).id || '', ...emptyCommand(), delayMs: 0 });
    const title = canRename ? (draft.label || 'Button') : KEY_LABELS[ref.key];
    const root = $('modalRoot');
    root.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal room-modal" role="dialog" aria-label="Edit room button">
          <div class="modal-header">
            <h2>Room button \u2014 ${esc(title)}</h2>
            <button type="button" class="modal-close btn btn-ghost btn-sm">Close</button>
          </div>
          <form id="roomButtonForm" class="modal-body">
            <p class="dt-hint">For <strong>${esc(room)}</strong>. One press runs every step below, in order \u2014 for example: display power on, display input HDMI 1, switcher input 1. Add a wait after a step when a device needs time (a display warming up, for instance).</p>
            ${canRename ? `<label>Button name<input type="text" name="btn_label" value="${esc(draft.label)}" maxlength="40" /></label>` : ''}
            ${canColor ? colorPickerHtml(draft.color) : ''}
            ${ref.kind === 'key' && ref.key === 'volumeSet' ? '<p class="dt-hint">Use <span class="mono">{value}</span> where the slider value (0\u2013100) should go.</p>' : ''}
            <h3>Steps</h3>
            <div class="steps">${draft.steps.map((st, i) => stepHtml(st, i, draft.steps.length)).join('')}</div>
            <button type="button" class="btn btn-secondary btn-sm" id="stepAdd">+ Add step</button>
            <div class="modal-actions modal-actions-split">
              <span>${isList ? '<button type="button" class="btn btn-ghost" id="buttonRemove">Remove button</button>' : ''}</span>
              <span class="room-modal-actions"><button type="button" class="btn btn-secondary" id="stepTest">Test now</button><button type="submit" class="btn btn-primary">Save</button></span>
            </div>
          </form>
        </div>
      </div>`;
    document.addEventListener('keydown', onEsc);
    const form = root.querySelector('#roomButtonForm');
    root.querySelector('.modal-close').addEventListener('click', closeModal);
    root.querySelector('.modal-backdrop').addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-backdrop')) closeModal(); });

    let chosenColor = draft.color;
    const collectDraft = () => {
      if (form.elements.btn_label) draft.label = form.elements.btn_label.value.trim();
      draft.color = chosenColor;
      draft.steps = draft.steps.map((st, i) => ({
        deviceId: form.elements[`s${i}_device`].value,
        ...readCommand(form, `s${i}`),
        delayMs: Math.min(60000, Math.max(0, Number(form.elements[`s${i}_delay`].value) || 0)),
      }));
    };
    const rerender = () => { collectDraft(); openRoomButtonEditor(ref, draft); };

    // colour
    if (canColor) {
      const preview = root.querySelector('#colorPreview');
      const show = () => {
        root.querySelectorAll('.swatch').forEach((sw) => sw.setAttribute('aria-pressed', String(sw.dataset.color === chosenColor)));
        preview.textContent = (form.elements.btn_label && form.elements.btn_label.value.trim()) || title;
        applyColor(preview, { color: chosenColor });
        if (chosenColor) root.querySelector('#colorCustom').value = chosenColor;
      };
      root.querySelectorAll('.swatch').forEach((sw) => sw.addEventListener('click', () => { chosenColor = sw.dataset.color; show(); }));
      root.querySelector('#colorCustom').addEventListener('input', (e) => { chosenColor = validColor(e.target.value); show(); });
      if (form.elements.btn_label) form.elements.btn_label.addEventListener('input', show);
      show();
    }

    // saved commands of each step's device
    const fillSaved = async (i) => {
      const sel = form.elements[`s${i}_saved`];
      const deviceId = form.elements[`s${i}_device`].value;
      const list = await savedCommandsOf(deviceId);
      if (!sel.isConnected) return;
      sel.innerHTML = `<option value="">${deviceId ? (list.length ? '\u2014 type it below, or pick one \u2014' : 'No saved commands for this device') : 'Choose a device first'}</option>`
        + list.map((c, n) => `<option value="${n}">${esc(c.label)}</option>`).join('');
      sel.onchange = () => {
        const c = list[Number(sel.value)];
        if (!c) return;
        ['payload', 'encoding', 'delimiter', 'delimiterCustom', 'delimiterEncoding'].forEach((f) => { form.elements[`s${i}_${f}`].value = c.command[f] || ''; });
      };
    };
    draft.steps.forEach((_, i) => {
      fillSaved(i);
      form.elements[`s${i}_device`].addEventListener('change', () => fillSaved(i));
    });

    root.querySelector('#stepAdd').addEventListener('click', () => {
      collectDraft();
      const last = draft.steps[draft.steps.length - 1];
      draft.steps.push({ deviceId: last ? last.deviceId : '', ...emptyCommand(), delayMs: 0 });
      openRoomButtonEditor(ref, draft);
    });
    root.querySelectorAll('.step-remove').forEach((b) => b.addEventListener('click', () => { collectDraft(); draft.steps.splice(Number(b.dataset.step), 1); openRoomButtonEditor(ref, draft); }));
    root.querySelectorAll('.step-up').forEach((b) => b.addEventListener('click', () => { collectDraft(); const i = Number(b.dataset.step); [draft.steps[i - 1], draft.steps[i]] = [draft.steps[i], draft.steps[i - 1]]; openRoomButtonEditor(ref, draft); }));
    root.querySelectorAll('.step-down').forEach((b) => b.addEventListener('click', () => { collectDraft(); const i = Number(b.dataset.step); [draft.steps[i + 1], draft.steps[i]] = [draft.steps[i], draft.steps[i + 1]]; openRoomButtonEditor(ref, draft); }));
    root.querySelector('#stepTest').addEventListener('click', async (e) => {
      collectDraft();
      e.currentTarget.disabled = true;
      await runSteps(draft.steps, draft.label || title, ref.key === 'volumeSet' ? $('volSlider').value : undefined);
      e.currentTarget.disabled = false;
    });
    if (isList) {
      root.querySelector('#buttonRemove').addEventListener('click', async () => {
        if (room !== currentRoom) { closeModal(); return; }
        currentMapping[ref.kind].splice(ref.index, 1);
        await saveMapping();
        closeModal();
        showFeedback('Button removed', false);
      });
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (room !== currentRoom) { closeModal(); return; }
      collectDraft();
      const target = getCommand(ref);
      target.steps = draft.steps.filter((st) => st.deviceId || (st.payload && st.payload.trim()));
      if (canColor) { if (draft.color) target.color = draft.color; else delete target.color; }
      if (canRename) {
        const fallback = isList ? (ref.kind === 'sources' ? `Source ${ref.index + 1}` : `Button ${ref.index + 1}`) : DEFAULT_LABELS[ref.key];
        target.label = draft.label || fallback;
      }
      await saveMapping();
      closeModal();
      showFeedback(`Saved for ${room}`, false);
    });
    void rerender; // (kept for clarity: every structural change re-renders from the draft)
  }

  // ---------- init ----------
  function init() {
    AppState.onDevicesChange(syncDevices);
    syncDevices(AppState.devices);
    renderControls();

    $('controlDevice').addEventListener('change', () => loadTarget($('controlDevice').value || ''));
    $('openMappingBtn').addEventListener('click', () => openMappingModal());

    // Commands loaded from "Get details" on the Devices page
    document.addEventListener('mappingchanged', (e) => { if (e.detail.deviceId === currentDeviceId) loadTarget(currentValue()); });

    $('editModeBtn').addEventListener('click', () => { editMode = !editMode; renderControls(); });

    Object.entries(BUTTONS).forEach(([id, key]) => {
      const ref = { kind: 'key', key };
      const feedback = () => (RENAMEABLE.includes(key) ? `${currentMapping[key].label} sent` : FEEDBACK[key]);
      if (!RENAMEABLE.includes(key)) { /* volume +/- and the like keep their fixed names */ }
      $(id).addEventListener('click', () => activate(ref, feedback()));
      $(id).addEventListener('contextmenu', (e) => { e.preventDefault(); if (hasTarget()) openButtonEditor(ref); });
    });
    $('volSlider').addEventListener('contextmenu', (e) => { e.preventDefault(); if (hasTarget()) openButtonEditor({ kind: 'key', key: 'volumeSet' }); });

    const slider = $('volSlider');
    slider.addEventListener('change', () => {
      const cmd = currentMapping.volumeSet;
      if (editMode || !hasCommand(cmd)) { if (hasTarget()) openButtonEditor({ kind: 'key', key: 'volumeSet' }); return; }
      sendCommand(currentRoom ? { ...cmd, label: `Volume ${slider.value}` } : cmd, `Volume set to ${slider.value}`, slider.value);
    });
  }

  window.ControlTab = { init };
}());
