(function devicesTab() {
  const $ = (id) => document.getElementById(id);
  let scanning = false;
  let lastScan = null;

  function statusDotClass(status) {
    return { online: 'dot-online', offline: 'dot-offline', unresponsive: 'dot-unresponsive' }[status] || 'dot-unknown';
  }

  function cleanError(err) {
    return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  // Model / firmware / serial / MAC / protocol read from the device (kept on the device record).
  function infoHtml(d) {
    const i = d.info;
    if (!i) return '<span class="info-sub">Not read yet</span>';
    if (i.reading) return '<span class="info-reading">Reading details\u2026</span>';
    if (i.reachable === false) return '<span class="info-sub">No answer when last checked</span>';
    const title = [i.manufacturer, i.model].filter(Boolean).join(' ') || i.name || i.description || 'Unknown device';
    const lines = [
      i.firmware ? `Firmware ${esc(i.firmware)}` : '',
      i.serial ? `S/N ${esc(i.serial)}` : '',
      i.mac ? `MAC <span class="mono">${esc(i.mac)}</span>` : '',
      i.protocol ? `Protocol: ${esc(i.protocol)}${i.controlPort ? ` (port ${esc(i.controlPort)})` : ''}` : '',
    ].filter(Boolean);
    return `<div class="info-title">${esc(title)}</div>${lines.length ? `<div class="info-sub">${lines.join(' \u00B7 ')}</div>` : ''}`
      + (i.needsLogin ? '<button type="button" class="link-btn login-device" data-id="' + esc(d.id) + '">Login needed for more \u2192</button>' : '');
  }

  // ---------- open a device's web page in the browser ----------
  const WEB_PORTS = [80, 443, 8080, 8443, 8000, 81];
  function wireOpenWeb(root) {
    root.querySelectorAll('.open-web').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const label = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Opening\u2026';
        const ports = String(btn.dataset.ports || '').split(',').map(Number).filter(Boolean);
        const r = await window.api.web.open(btn.dataset.ip, ports);
        btn.textContent = r.ok ? (r.found ? 'Opened' : 'Opened (no answer)') : 'Failed';
        btn.title = r.ok ? (r.found ? `Opened ${r.url}` : `No web port answered; opened ${r.url} anyway`) : r.error;
        setTimeout(() => { btn.disabled = false; btn.textContent = label; }, 2500);
      });
    });
  }

  // ---------- rooms: filter chips, grouping, change a device's room ----------
  const ROOM_KEY = 'avcs.roomFilter';
  const NO_ROOM = '__none__';
  let roomFilter = (() => { try { return localStorage.getItem(ROOM_KEY) || ''; } catch (e) { return ''; } })();

  function renderRoomChips(devices) {
    const rooms = AppState.rooms || [];
    if (roomFilter && roomFilter !== NO_ROOM && !rooms.includes(roomFilter)) roomFilter = '';
    if (roomFilter === NO_ROOM && !devices.some((d) => !d.room)) roomFilter = ''; // nothing left without a room
    const count = (list) => {
      const online = list.filter((d) => d.status === 'online').length;
      return `<span class="room-count ${list.length && online === list.length ? 'all-up' : online ? 'some-up' : ''}">${online}/${list.length}</span>`;
    };
    const chip = (value, label, list) => `<button type="button" class="room-chip" data-room="${esc(value)}" aria-pressed="${String(roomFilter === value)}">${esc(label)} ${count(list)}</button>`;
    const unassigned = devices.filter((d) => !d.room);
    $('roomChips').innerHTML = chip('', 'All rooms', devices)
      + rooms.map((r) => chip(r, r, devices.filter((d) => d.room === r))).join('')
      + (unassigned.length ? chip(NO_ROOM, 'No room', unassigned) : '');
    $('roomChips').querySelectorAll('.room-chip').forEach((b) => b.addEventListener('click', () => {
      roomFilter = b.dataset.room;
      try { localStorage.setItem(ROOM_KEY, roomFilter); } catch (e) { /* not kept */ }
      renderDeviceTable(AppState.devices);
    }));
    $('roomOptions').innerHTML = rooms.map((r) => `<option value="${esc(r)}"></option>`).join('');
  }

  function rowHtml(d) {
    return `
      <tr data-id="${esc(d.id)}">
        <td class="name-cell"><div class="name-line"><span class="status-dot ${statusDotClass(d.status)}"></span><span>${esc(d.name)}</span></div><div class="info-sub">${esc(d.status || 'unknown')}${d.lastSeen ? ` \u00B7 seen ${esc(new Date(d.lastSeen).toLocaleTimeString())}` : ''}</div></td>
        <td class="mono addr-cell">${esc(d.ip)}<div class="port-line"><input type="number" class="port-input" data-id="${esc(d.id)}" min="1" max="65535" value="${esc(d.port || '')}" placeholder="port" aria-label="Port for ${esc(d.name)}" /><span class="info-sub">${esc(String(d.protocol).toUpperCase())}</span></div>${!d.port ? '<div class="info-sub port-missing">No port yet \u2014 Details can find it</div>' : (d.info && d.info.portFound ? '<div class="info-sub">Port found by Get details</div>' : '')}</td>
        <td class="info-cell">${infoHtml(d)}</td>
        <td><input type="text" class="room-input" data-id="${esc(d.id)}" list="roomOptions" value="${esc(d.room || '')}" placeholder="No room" aria-label="Room for ${esc(d.name)}" /></td>
        <td class="actions-cell"><div class="row-actions"><button class="btn btn-secondary btn-sm open-web" data-ip="${esc(d.ip)}" data-ports="${esc(d.port)}" title="Open this device's web page in your browser">Open web</button><button class="btn btn-secondary btn-sm details-device" data-id="${esc(d.id)}">Details</button><button class="btn btn-ghost btn-sm refresh-device" data-id="${esc(d.id)}" title="Read the device details again" ${d.info && d.info.reading ? 'disabled' : ''}>Refresh</button><button class="btn btn-ghost btn-sm remove-device" data-id="${esc(d.id)}">Remove</button></div></td>
      </tr>`;
  }

  // ---------- known devices table ----------
  function renderDeviceTable(devices) {
    const body = $('deviceTableBody');
    $('deviceCount').textContent = devices.length;
    renderRoomChips(devices);
    // don't redraw under someone typing a room name
    if (body.contains(document.activeElement) && /room-input|port-input/.test(document.activeElement.className)) return;

    if (!devices.length) {
      body.innerHTML = '<tr><td colspan="5" class="scan-empty">No devices yet \u2014 add one above or run a scan.</td></tr>';
      return;
    }

    const shown = roomFilter === NO_ROOM ? devices.filter((d) => !d.room) : roomFilter ? devices.filter((d) => d.room === roomFilter) : devices;
    if (!shown.length) {
      body.innerHTML = '<tr><td colspan="5" class="scan-empty">No devices in this room yet \u2014 type the room name in a device\u2019s Room box, or add a device with this room.</td></tr>';
    } else if (roomFilter) {
      body.innerHTML = shown.map(rowHtml).join('');
    } else {
      // All rooms: grouped, each group with its own online count
      const groups = new Map();
      shown.forEach((d) => { const k = d.room || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); });
      const order = [...groups.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b, undefined, { numeric: true }));
      body.innerHTML = order.map((k) => {
        const list = groups.get(k);
        const online = list.filter((d) => d.status === 'online').length;
        return `<tr class="room-group-row"><td colspan="5">${esc(k || 'No room')} <span class="info-sub">${online} of ${list.length} online</span></td></tr>${list.map(rowHtml).join('')}`;
      }).join('');
    }

    body.querySelectorAll('.port-input').forEach((input) => {
      const save = async () => {
        const device = AppState.devices.find((d) => d.id === input.dataset.id);
        const n = parseInt(input.value, 10);
        const port = n >= 1 && n <= 65535 ? n : null;
        if (!device || (device.port || null) === port) return;
        await window.api.devices.update(device.id, { port });
        input.blur();
        await refreshDevices();
      };
      input.addEventListener('change', save);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    });
    body.querySelectorAll('.room-input').forEach((input) => {
      const save = async () => {
        const device = AppState.devices.find((d) => d.id === input.dataset.id);
        const room = input.value.trim().slice(0, 60);
        if (!device || (device.room || '') === room) return;
        await window.api.devices.update(device.id, { room });
        input.blur();
        await refreshDevices();
      };
      input.addEventListener('change', save);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    });
    wireOpenWeb(body);
    body.querySelectorAll('.refresh-device').forEach((btn) => {
      btn.addEventListener('click', () => { btn.disabled = true; window.api.probe.refreshDevice(btn.dataset.id); });
    });
    body.querySelectorAll('.login-device').forEach((btn) => {
      btn.addEventListener('click', () => {
        const device = AppState.devices.find((d) => d.id === btn.dataset.id);
        if (device && window.DeviceDetails) window.DeviceDetails.open({ ip: device.ip, port: device.port, deviceId: device.id });
      });
    });
    body.querySelectorAll('.details-device').forEach((btn) => {
      btn.addEventListener('click', () => {
        const device = AppState.devices.find((d) => d.id === btn.dataset.id);
        if (device && window.DeviceDetails) window.DeviceDetails.open({ ip: device.ip, port: device.port, deviceId: device.id });
      });
    });
    body.querySelectorAll('.remove-device').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.api.devices.remove(btn.dataset.id);
        await refreshDevices();
        if (lastScan) renderScanResults(lastScan);
      });
    });
  }

  // ---------- discovery results ----------
  const isKnown = (ip, port) => AppState.devices.some((d) => d.ip === ip && Number(d.port) === Number(port));
  const hasAnyPort = (ip) => AppState.devices.some((d) => d.ip === ip);

  function prefillAddForm({ ip, name }) {
    const panel = $('addDevicePanel');
    setPanelCollapsed(panel, false);
    const form = $('addDeviceForm');
    form.elements.ip.value = ip;
    form.elements.name.value = name || ip;
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    form.elements.port.focus();
  }

  async function addFromScan(result, port) {
    await window.api.devices.add({
      name: result.hostname ? result.hostname.split('.')[0] : result.ip,
      ip: result.ip,
      port,
      protocol: 'tcp',
      room: '',
    });
    await refreshDevices();
    renderScanResults(lastScan);
  }

  function renderScanResults(scan) {
    const list = $('scanResults');
    const summary = $('scanSummary');
    const { results } = scan;

    const n = results.length;
    const portsText = scan.usedDefaultPorts
      ? `${scan.portsUsed.length} common AV ports`
      : `${scan.portsUsed.length} port${scan.portsUsed.length === 1 ? '' : 's'}`;
    summary.textContent = scan.live
      ? `Found ${n} device${n === 1 ? '' : 's'} so far\u2026`
      : `${scan.cancelled ? 'Stopped early \u2014 ' : ''}Found ${n} device${n === 1 ? '' : 's'} \u00B7 checked ${scan.scannedHosts} of ${scan.totalHosts} addresses \u00B7 ${portsText}`;
    summary.classList.remove('hidden');

    if (!n && scan.live) { list.innerHTML = ''; return; }
    if (!n) {
      list.innerHTML = '<li class="scan-empty">Nothing answered. A device that blocks ping and uses a port outside the list won\u2019t show up \u2014 try entering its port above, or add it manually.</li>';
      return;
    }

    list.innerHTML = results.map((r, i) => {
      const sub = [r.hostname, r.mac].filter(Boolean).map(esc).join(' \u00B7 ') || 'No hostname';
      const chips = [
        r.alive ? '<span class="chip chip-ping">Replies to ping</span>' : '',
        ...r.openPorts.map((p) => `
          <button type="button" class="chip add-port" data-i="${i}" data-port="${p.port}" ${isKnown(r.ip, p.port) ? 'disabled' : ''} title="Add this device using port ${p.port}">
            ${p.port}${p.service ? ` ${esc(p.service)}` : ''}
          </button>`),
      ].join('');
      let action;
      if (r.openPorts.length) {
        const allKnown = r.openPorts.every((p) => isKnown(r.ip, p.port));
        action = `<button type="button" class="btn btn-ghost btn-sm add-first" data-i="${i}" ${allKnown ? 'disabled' : ''}>${allKnown ? 'Added' : 'Add'}</button>`;
      } else {
        action = hasAnyPort(r.ip)
          ? '<button type="button" class="btn btn-ghost btn-sm" disabled>Added</button>'
          : `<button type="button" class="btn btn-ghost btn-sm add-noport" data-i="${i}" title="Add without a port; Get details looks for it">Add</button>`;
      }
      const hasWeb = r.openPorts.some((p) => WEB_PORTS.includes(p.port));
      const web = hasWeb ? `<button type="button" class="btn btn-secondary btn-sm open-web" data-ip="${esc(r.ip)}" data-ports="${esc(r.openPorts.map((p) => p.port).join(','))}" title="Open this device's web page in your browser">Open web</button>` : '';
      return `
        <li class="scan-result-item">
          <div class="scan-main"><span class="mono scan-ip">${esc(r.ip)}</span><span class="scan-sub">${sub}</span></div>
          <div class="scan-chips">${chips}</div>
          <div class="scan-actions">${web}${action}</div>
        </li>`;
    }).join('');

    wireOpenWeb(list);
    list.querySelectorAll('.add-port').forEach((btn) => {
      btn.addEventListener('click', () => addFromScan(results[Number(btn.dataset.i)], Number(btn.dataset.port)));
    });
    list.querySelectorAll('.add-first').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = results[Number(btn.dataset.i)];
        const next = r.openPorts.find((p) => !isKnown(r.ip, p.port));
        if (next) addFromScan(r, next.port);
      });
    });
    list.querySelectorAll('.add-noport').forEach((btn) => {
      btn.addEventListener('click', () => addFromScan(results[Number(btn.dataset.i)], null));
    });
    list.querySelectorAll('.add-manual').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = results[Number(btn.dataset.i)];
        prefillAddForm({ ip: r.ip, name: r.hostname ? r.hostname.split('.')[0] : r.ip });
      });
    });
  }

  function setScanning(on) {
    scanning = on;
    $('scanBtn').disabled = on;
    $('cancelScanBtn').classList.toggle('hidden', !on);
    $('scanProgress').classList.toggle('hidden', !on);
  }

  async function runScan(form) {
    if (scanning) return;
    let target = form.elements.target.value.trim();

    // Nothing typed? Scan the network this PC is on.
    if (!target) {
      const nets = await window.api.discovery.localNetworks();
      if (nets.length) {
        target = nets[0].cidr;
        form.elements.target.value = target;
      }
    }

    setScanning(true);
    $('progressFill').style.width = '0%';
    $('progressLabel').textContent = 'Starting\u2026';
    $('scanSummary').classList.add('hidden');
    $('scanResults').innerHTML = '';

    const unsubscribe = window.api.discovery.onProgress(({ scanned, total, found }) => {
      $('progressFill').style.width = `${total ? Math.round((scanned / total) * 100) : 0}%`;
      $('progressLabel').textContent = `Scanned ${scanned} / ${total} addresses \u00B7 ${found} found`;
    });
    // Devices appear in the list as soon as they answer, not only when the sweep ends.
    const live = new Map();
    let drawQueued = false;
    const unsubscribeFound = window.api.discovery.onFound((r) => {
      live.set(r.ip, r);
      if (drawQueued) return;
      drawQueued = true;
      requestAnimationFrame(() => {
        drawQueued = false;
        if (!scanning) return;
        const results = [...live.values()].sort((a, b) => a.ip.split('.').reduce((x, o) => x * 256 + Number(o), 0) - b.ip.split('.').reduce((x, o) => x * 256 + Number(o), 0));
        lastScan = { results, live: true, portsUsed: [], scannedHosts: 0, totalHosts: 0 };
        renderScanResults(lastScan);
      });
    });

    try {
      lastScan = await window.api.discovery.scan({ target, ports: form.elements.ports.value });
      renderScanResults(lastScan);
    } catch (err) {
      lastScan = null;
      $('scanResults').innerHTML = `<li class="scan-empty">${esc(cleanError(err))}</li>`;
    } finally {
      unsubscribe();
      unsubscribeFound();
      setScanning(false);
    }
  }

  async function renderNetworkChips() {
    const nets = await window.api.discovery.localNetworks();
    const row = $('networkChips');
    if (!nets.length) { row.innerHTML = ''; return; }
    row.innerHTML = `<span class="chip-label">This PC is on:</span>${nets.map((n) => `<button type="button" class="chip use-network" data-cidr="${esc(n.cidr)}" title="${esc(n.name)} \u2014 ${esc(n.address)}">${esc(n.cidr)}</button>`).join('')}`;
    row.querySelectorAll('.use-network').forEach((btn) => {
      btn.addEventListener('click', () => { $('discoveryForm').elements.target.value = btn.dataset.cidr; });
    });
    if (!$('discoveryForm').elements.target.value) $('discoveryForm').elements.target.value = nets[0].cidr;
  }

  function init() {
    AppState.onDevicesChange(renderDeviceTable);
    $('newRoomForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('newRoomName').value.trim();
      if (!name) return;
      await window.api.rooms.add(name);
      $('newRoomName').value = '';
      roomFilter = name;
      try { localStorage.setItem(ROOM_KEY, roomFilter); } catch (err) { /* not kept */ }
      await refreshRooms();
    });
    // Details read in the background after a device is added (or refreshed).
    let infoTimer = null;
    window.api.devices.onInfoUpdate(() => {
      clearTimeout(infoTimer);
      infoTimer = setTimeout(() => refreshDevices(), 100);
    });
    renderDeviceTable(AppState.devices);
    renderNetworkChips();

    $('addDeviceForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      await window.api.devices.add({
        name: form.elements.name.value.trim(),
        ip: form.elements.ip.value.trim(),
        port: form.elements.port.value,
        protocol: form.elements.protocol.value,
        room: form.elements.room.value.trim(),
      });
      form.reset();
      await refreshDevices();
      if (lastScan) renderScanResults(lastScan);
    });

    $('discoveryForm').addEventListener('submit', (e) => {
      e.preventDefault();
      runScan(e.target);
    });
    $('cancelScanBtn').addEventListener('click', () => {
      $('progressLabel').textContent = 'Stopping\u2026';
      window.api.discovery.cancel();
    });
  }

  window.DevicesTab = { init };
}());
