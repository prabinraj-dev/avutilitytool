const { Session } = require('./session');

// Reads whatever a text-control port says on connect (many devices greet with their model).
async function readBanner(ip, port, { realPort, timeoutMs = 1500 } = {}) {
  let s;
  try {
    s = await Session.open(ip, realPort || port, 2000, { telnet: true });
    let text = (await s.read({ quietMs: 400, maxMs: timeoutMs })).toString('latin1');
    if (!text.trim()) text = (await s.ask('\r\n', { quietMs: 400, maxMs: timeoutMs })).toString('latin1');
    const clean = text.replace(/[^\x20-\x7e\r\n]/g, '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).slice(0, 4).join(' / ');
    return clean ? { port, text: clean.slice(0, 200) } : null;
  } catch (e) {
    return null;
  } finally {
    if (s) s.close();
  }
}

module.exports = { readBanner };
