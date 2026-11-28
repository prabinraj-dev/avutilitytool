const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Packet capture with Windows' built-in Packet Monitor (pktmon), so nothing has to be installed.
// It needs administrator rights: Windows shows one permission prompt per capture.

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

// The script that runs elevated. It listens for `seconds` (or until the stop file appears),
// converts the capture to pcapng and writes "ok" or an error into the done file.
function captureScript({ base, seconds, stopFile, doneFile }) {
  return `
$ErrorActionPreference = 'Continue'
$etl = ${psQuote(`${base}.etl`)}
$out = ${psQuote(`${base}.pcapng`)}
$done = ${psQuote(doneFile)}
$stop = ${psQuote(stopFile)}
try {
  pktmon stop 2>&1 | Out-Null
  pktmon filter remove 2>&1 | Out-Null
  $r = pktmon start --capture --comp nics --pkt-size 0 --file-name $etl 2>&1
  if ($LASTEXITCODE -ne 0) { $r = pktmon start --etw -p 0 -f $etl 2>&1 }
  if ($LASTEXITCODE -ne 0) { Set-Content -Path $done -Value ("error: could not start Packet Monitor: " + ($r | Out-String)); exit 1 }
  for ($i = 0; $i -lt ${Number(seconds) || 30}; $i++) {
    if (Test-Path $stop) { break }
    Start-Sleep -Seconds 1
  }
  pktmon stop 2>&1 | Out-Null
  $c = pktmon etl2pcap $etl --out $out 2>&1
  if (-not (Test-Path $out)) { $c = pktmon pcapng $etl --out $out 2>&1 }
  Remove-Item -Path $etl -ErrorAction SilentlyContinue
  if (Test-Path $out) { Set-Content -Path $done -Value 'ok' }
  else { Set-Content -Path $done -Value ("error: could not convert the capture: " + ($c | Out-String)) }
} catch {
  Set-Content -Path $done -Value ("error: " + $_.Exception.Message)
}
`;
}

// Runs a PowerShell script elevated (UAC prompt) and waits for it to finish.
function runElevated(scriptPath) {
  return new Promise((resolve) => {
    const inner = `Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',${psQuote(scriptPath)} -Verb RunAs -WindowStyle Hidden -Wait`;
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', inner], { windowsHide: true, timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      const text = `${stderr || ''}${stdout || ''}`;
      if (err && /cancel/i.test(text)) resolve({ ok: false, declined: true });
      else if (err) resolve({ ok: false, error: text.trim().split(/\r?\n/)[0] || err.message });
      else resolve({ ok: true });
    });
  });
}

class Capture {
  constructor() {
    this.active = null;
  }

  // onTick(secondsLeft) is called every second while listening.
  async run({ seconds = 30, onTick = () => {} }) {
    if (process.platform !== 'win32') return { ok: false, error: 'Listening for devices on the network cable needs Windows.' };
    if (this.active) return { ok: false, error: 'Already listening.' };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avcu-find-'));
    const base = path.join(dir, 'capture');
    const stopFile = path.join(dir, 'stop');
    const doneFile = path.join(dir, 'done');
    const script = path.join(dir, 'capture.ps1');
    fs.writeFileSync(script, `﻿${captureScript({ base, seconds, stopFile, doneFile })}`, 'utf8');
    this.active = { stopFile };
    let left = seconds;
    const ticker = setInterval(() => { left -= 1; if (left >= 0) onTick(left); }, 1000);
    try {
      const r = await runElevated(script);
      if (!r.ok) return r;
      const done = fs.existsSync(doneFile) ? fs.readFileSync(doneFile, 'utf8').replace(/^﻿/, '').trim() : '';
      if (done !== 'ok') return { ok: false, error: done.replace(/^error:\s*/, '') || 'The capture did not finish.' };
      return { ok: true, data: fs.readFileSync(`${base}.pcapng`) };
    } finally {
      clearInterval(ticker);
      this.active = null;
      fs.rm(dir, { recursive: true, force: true }, () => {});
    }
  }

  stop() {
    if (this.active) { try { fs.writeFileSync(this.active.stopFile, 'stop'); } catch (e) { /* gone */ } }
  }
}

// Gives this PC a second IP address in the device's subnet, so it can reach a device
// that still has its factory address. Needs administrator rights (one prompt).
function changeAddress({ action, adapter, ip, mask = '255.255.255.0' }) {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, error: 'This needs Windows.' });
  if (!/^[\w ()\-.#]{1,80}$/.test(adapter || '') || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip || '') || !/^\d{1,3}(\.\d{1,3}){3}$/.test(mask)) {
    return Promise.resolve({ ok: false, error: 'Invalid adapter or address.' });
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avcu-ip-'));
  const script = path.join(dir, 'ip.ps1');
  const doneFile = path.join(dir, 'done');
  const cmd = action === 'remove'
    ? `netsh interface ipv4 delete address name=${psQuote(adapter)} address=${ip}`
    : `netsh interface ipv4 add address name=${psQuote(adapter)} address=${ip} mask=${mask}`;
  fs.writeFileSync(script, `﻿$r = ${cmd} 2>&1\nif ($LASTEXITCODE -eq 0) { Set-Content -Path ${psQuote(doneFile)} -Value 'ok' } else { Set-Content -Path ${psQuote(doneFile)} -Value ($r | Out-String) }\n`, 'utf8');
  return runElevated(script).then((r) => {
    if (!r.ok) return r;
    const done = fs.existsSync(doneFile) ? fs.readFileSync(doneFile, 'utf8').replace(/^﻿/, '').trim() : '';
    return done === 'ok' ? { ok: true } : { ok: false, error: done || 'Windows did not change the address.' };
  }).finally(() => fs.rm(dir, { recursive: true, force: true }, () => {}));
}

module.exports = { Capture, captureScript, changeAddress };
