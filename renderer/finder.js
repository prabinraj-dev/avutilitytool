// "Find device on network": listen on the cable and match devices by full or partial MAC.
(function finder() {
  const $ = (id) => document.getElementById(id);
  let listening = false;
  let last = null;
  let adapters = [];

  const hex = (t) => String(t || '').replace(/[^0-9a-f]/gi, '').toUpperCase();

  function ipToInt(ip) { return ip.split('.').reduce((a, o) => (a * 256) + Number(o), 0); }
  function maskBits(mask) { return mask.split('.').reduce((n, o) => n + Number(o).toString(2).split('1').length - 1, 0); }
  // Is this IP inside one of this PC's own subnets? Then it can be reached without changes.
  function reachable(ip) {
    return adapters.some((a) => a.addresses.some((x) => {
      const bits = maskBits(x.mask);
      const m = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return ((ipToInt(x.ip) & m) >>> 0) === ((ipToInt(ip) & m) >>> 0);
    }));
  }

  // Highlights the part of the MAC that matched what was typed.
  function macHtml(mac, prefix) {
    if (!prefix) return esc(mac);
    let count = 0; let cut = 0;
    for (; cut < mac.length && count < prefix.length; cut += 1) if (/[0-9A-F]/i.test(mac[cut])) count += 1;
    return `<mark>${esc(mac.slice(0, cut))}</mark>${esc(mac.slice(cut))}`;
  }

  function adapterSelect() {
    const eth = adapters.find((a) => /ethernet|lan/i.test(a.name)) || adapters[0];
    return `<label>Network adapter for &ldquo;Connect&rdquo;
      <select id="finderAdapter">${adapters.map((a) => `<option value="${esc(a.name)}" ${eth && eth.name === a.name ? 'selected' : ''}>${esc(a.name)} (${esc(a.addresses.map((x) => x.ip).join(', '))})</option>`).join('')}</select></label>`;
  }

  function itemHtml(d, i, prefix) {
    const ip = d.ips[0] || '';
    const status = ip
      ? `<span class="finder-ip">${esc(d.ips.join(', '))}</span>`
      : (d.dhcp ? '<span class="finder-sub">No IP yet \u2014 it is asking for one by DHCP</span>'
        : d.probing ? `<span class="finder-sub">Checking address <span class="mono">${esc(d.probing)}</span></span>`
          : '<span class="finder-sub">IP not seen yet \u2014 try replugging it and listen again</span>');
    const extra = [
      d.hostnames.length ? `Name: ${esc(d.hostnames.join(', '))}` : '',
      d.vendorClass ? `DHCP vendor: ${esc(d.vendorClass)}` : '',
      d.lldpDescription ? esc(d.lldpDescription) : '',
      d.gatewayHints.length ? `Looks for gateway ${esc(d.gatewayHints.slice(0, 2).join(', '))}` : '',
      `Heard via ${esc(d.via.join(', '))}`,
    ].filter(Boolean).join(' \u00B7 ');
    const needsConnect = ip && !reachable(ip);
    return `
      <li class="finder-item${d.match ? ' is-match' : ''}">
        <div><div class="finder-mac">${macHtml(d.mac, prefix)}</div><div class="finder-sub">${esc(d.vendor || 'Unknown maker')}</div></div>
        <div>${status}<div class="finder-sub">${extra}</div></div>
        <div class="finder-actions">
          ${needsConnect ? `<button type="button" class="btn btn-primary btn-sm f-connect" data-i="${i}" title="Give this PC an address in the device's subnet">Connect to it</button>` : ''}
          ${ip ? `<button type="button" class="btn btn-secondary btn-sm f-add" data-i="${i}">Add device</button>
                  <button type="button" class="btn btn-ghost btn-sm f-details" data-i="${i}">Details</button>` : ''}
        </div>
      </li>`;
  }

  function render(r) {
    last = r;
    const box = $('finderResults');
    const prefix = r.prefix;
    let html = '';
    if (r.captured) {
      const list = prefix ? r.devices.filter((d) => d.match) : r.devices;
      const others = prefix ? r.devices.filter((d) => !d.match) : [];
      html += `<div class="finder-head"><strong>${prefix
        ? `${r.matches} device${r.matches === 1 ? '' : 's'} matching ${esc(prefix.match(/.{1,2}/g).join(':'))}`
        : `${r.devices.length} device${r.devices.length === 1 ? '' : 's'} heard`}</strong>${adapterSelect()}</div>`;
      html += list.length ? `<ul class="finder-list">${list.map((d) => itemHtml(d, r.devices.indexOf(d), prefix)).join('')}</ul>`
        : `<p class="dt-hint">${prefix ? 'No device with that MAC was heard. Check the cable, replug or power-cycle the device while listening, and try a longer listen.' : 'Nothing was heard. Check the cable and replug the device while listening.'}</p>`;
      if (others.length) {
        html += `<details class="details-section"><summary class="finder-sub">${others.length} other device${others.length === 1 ? '' : 's'} heard</summary><ul class="finder-list">${others.map((d) => itemHtml(d, r.devices.indexOf(d), '')).join('')}</ul></details>`;
      }
      if (!r.vendorsReady) html += '<p class="dt-hint">Maker names need the internet once (the MAC vendor list is downloaded and then kept on this PC).</p>';
    }
    if (r.mdns && r.mdns.length) {
      html += `<div class="details-section"><h4>Also heard by name (no MAC)</h4><ul class="finder-list">${r.mdns.map((m) => `
        <li class="finder-item"><div class="finder-ip">${esc(m.ip)}</div><div class="finder-sub">${esc(m.names.join(', ') || 'mDNS')}</div>
        <div class="finder-actions">${!reachable(m.ip) ? `<button type="button" class="btn btn-primary btn-sm f-connect-ip" data-ip="${esc(m.ip)}">Connect to it</button>` : ''}<button type="button" class="btn btn-ghost btn-sm f-details-ip" data-ip="${esc(m.ip)}">Details</button></div></li>`).join('')}</ul></div>`;
    }
    box.innerHTML = html;

    const adapterName = () => ($('finderAdapter') ? $('finderAdapter').value : (adapters[0] || {}).name);
    const connect = async (btn, ip) => {
      btn.disabled = true;
      $('finderStatus').textContent = 'Windows will ask for permission to add an address\u2026';
      const res = await window.api.finder.connect({ adapter: adapterName(), deviceIp: ip });
      if (res.ok) {
        $('finderStatus').textContent = res.already ? `This PC can already reach ${ip}.` : `This PC now also has ${res.ip} on ${adapterName()}, so it can reach ${ip}. Remove it below when you are done.`;
        adapters = await window.api.finder.adapters();
        renderTemp();
        render(last);
      } else {
        btn.disabled = false;
        $('finderStatus').textContent = res.declined ? 'Administrator permission was not given, so no address was added.' : `Could not add the address: ${res.error}`;
      }
    };
    box.querySelectorAll('.f-connect').forEach((b) => b.addEventListener('click', () => connect(b, r.devices[Number(b.dataset.i)].ips[0])));
    box.querySelectorAll('.f-connect-ip').forEach((b) => b.addEventListener('click', () => connect(b, b.dataset.ip)));
    box.querySelectorAll('.f-details').forEach((b) => b.addEventListener('click', () => window.DeviceDetails.open({ ip: r.devices[Number(b.dataset.i)].ips[0] })));
    box.querySelectorAll('.f-details-ip').forEach((b) => b.addEventListener('click', () => window.DeviceDetails.open({ ip: b.dataset.ip })));
    box.querySelectorAll('.f-add').forEach((b) => b.addEventListener('click', async () => {
      const d = r.devices[Number(b.dataset.i)];
      b.disabled = true;
      await window.api.devices.add({ name: d.hostnames[0] || `${(d.vendor || 'Device').split(/[ ,]/)[0]} ${d.ips[0]}`, ip: d.ips[0], port: 23, protocol: 'tcp', room: '' });
      await refreshDevices();
      b.textContent = 'Added';
      $('finderStatus').textContent = 'Added. Its details are being read in the background (see Known devices).';
    }));
  }

  async function renderTemp() {
    const list = await window.api.finder.tempAddresses();
    $('finderTemp').innerHTML = list.length ? `<div class="details-section"><h4>Extra addresses on this PC</h4><ul class="finder-list">${list.map((a, i) => `
      <li class="finder-item"><div class="finder-ip">${esc(a.ip)}</div><div class="finder-sub">On ${esc(a.adapter)}, added to reach ${esc(a.deviceIp)}. It stays until removed.</div>
      <div class="finder-actions"><button type="button" class="btn btn-secondary btn-sm f-remove" data-i="${i}">Remove</button></div></li>`).join('')}</ul></div>` : '';
    $('finderTemp').querySelectorAll('.f-remove').forEach((b) => b.addEventListener('click', async () => {
      const a = list[Number(b.dataset.i)];
      b.disabled = true;
      const res = await window.api.finder.disconnect({ adapter: a.adapter, ip: a.ip });
      if (!res.ok) { b.disabled = false; $('finderStatus').textContent = res.declined ? 'Administrator permission was not given.' : `Could not remove it: ${res.error}`; return; }
      adapters = await window.api.finder.adapters();
      renderTemp();
    }));
  }

  function setListening(on) {
    listening = on;
    $('finderListen').disabled = on;
    $('finderStop').classList.toggle('hidden', !on);
  }

  async function listen() {
    if (listening) return;
    const mac = $('finderMac').value;
    const h = hex(mac);
    if (mac.trim() && (/[^0-9a-f:\-.\s]/i.test(mac) || h.length > 12)) {
      $('finderStatus').textContent = 'A MAC address uses 0-9 and A-F, up to 6 pairs (for example 00:10:7F).';
      return;
    }
    const admin = $('finderAdmin').checked;
    setListening(true);
    $('finderResults').innerHTML = '';
    $('finderStatus').textContent = admin
      ? 'Windows will ask for administrator permission. Then unplug and replug the device (or power-cycle it) while listening\u2026'
      : 'Listening for devices that announce a name\u2026';
    adapters = await window.api.finder.adapters();
    try {
      const r = await window.api.finder.start({ mac, seconds: Number($('finderSeconds').value), admin });
      if (!r.ok) { $('finderStatus').textContent = r.error; return; }
      if (r.declined) $('finderStatus').textContent = 'Administrator permission was not given, so only devices that announce a name could be found (without MAC).';
      else if (r.captureError) $('finderStatus').textContent = `Full listen did not work: ${r.captureError}`;
      else $('finderStatus').textContent = r.captured ? 'Done.' : '';
      render(r);
    } finally {
      setListening(false);
    }
  }

  let brandTimer = null;
  function brandSearch() {
    clearTimeout(brandTimer);
    const q = $('finderBrand').value.trim();
    if (q.length < 2) { $('finderBrandChips').innerHTML = ''; return; }
    brandTimer = setTimeout(async () => {
      const r = await window.api.finder.brand(q);
      if (!r.online) { $('finderBrandChips').innerHTML = '<span class="finder-sub">No internet connection: the MAC vendor list has to be downloaded once.</span>'; return; }
      $('finderBrandChips').innerHTML = r.prefixes.length
        ? `<span class="finder-sub">Click a prefix to search for it:</span>${r.prefixes.map((p) => `<button type="button" class="chip brand-prefix" data-prefix="${esc(p.prefix)}" title="${esc(p.vendor)}">${esc(p.prefix)} <span class="finder-sub">${esc(p.vendor.slice(0, 28))}</span></button>`).join('')}`
        : '<span class="finder-sub">No maker by that name in the MAC vendor list.</span>';
      $('finderBrandChips').querySelectorAll('.brand-prefix').forEach((b) => b.addEventListener('click', () => {
        $('finderMac').value = b.dataset.prefix;
        $('finderMac').focus();
      }));
    }, 250);
  }

  window.addEventListener('DOMContentLoaded', () => {
    $('finderForm').addEventListener('submit', (e) => { e.preventDefault(); listen(); });
    $('finderStop').addEventListener('click', () => { window.api.finder.stop(); $('finderStatus').textContent = 'Stopping\u2026'; });
    $('finderBrand').addEventListener('input', brandSearch);
    window.api.finder.onProgress(({ left }) => {
      if (listening) $('finderStatus').textContent = `Listening\u2026 ${left} s left. Unplug and replug the device (or power-cycle it) now.`;
    });
    window.api.finder.adapters().then((a) => { adapters = a; });
    renderTemp();
  });
}());
