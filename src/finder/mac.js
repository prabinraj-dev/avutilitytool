// MAC address helpers: full or partial MACs ("00:10:7F", "00107f", "00-10-7F-8A") are all accepted.
const hexOf = (text) => String(text || '').replace(/[^0-9a-f]/gi, '').toUpperCase();

function formatMac(hex) {
  return (hex.match(/.{1,2}/g) || []).join(':');
}

// Returns { prefix, valid, message } for what the user typed in the MAC box.
function parseMacQuery(text) {
  const raw = String(text || '').trim();
  if (!raw) return { prefix: '', valid: true };
  if (/[^0-9a-f:\-.\s]/i.test(raw)) return { prefix: '', valid: false, message: 'A MAC address uses only 0-9 and A-F, for example 00:10:7F' };
  const prefix = hexOf(raw);
  if (prefix.length > 12) return { prefix: '', valid: false, message: 'A MAC address has at most 12 hex digits (6 pairs)' };
  return { prefix, valid: true };
}

const matchesPrefix = (mac, prefix) => !prefix || hexOf(mac).startsWith(prefix);

// Vendor list (IEEE assignments): keys are 6, 7 or 9 hex digits. Longest match wins.
function vendorOf(oui, mac) {
  if (!oui) return '';
  const h = hexOf(mac);
  return oui[h.slice(0, 9)] || oui[h.slice(0, 7)] || oui[h.slice(0, 6)] || '';
}

// Brand name -> its MAC prefixes, for "search by brand".
function prefixesForBrand(oui, brand, limit = 40) {
  const q = String(brand || '').trim().toLowerCase();
  if (!oui || q.length < 2) return [];
  const out = [];
  for (const [k, v] of Object.entries(oui)) {
    if (v.toLowerCase().includes(q)) out.push({ prefix: formatMac(k), vendor: v });
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => a.prefix.localeCompare(b.prefix));
}

module.exports = {
  hexOf, formatMac, parseMacQuery, matchesPrefix, vendorOf, prefixesForBrand,
};
