'use strict';

// Site identity: the registrable domain (eTLD+1) behind a URL, host or cookie
// domain, plus local/public host classification. Needs the vendored `tldts`
// bundle (vendor/tldts/tldts.bundle.js) loaded first; it is read lazily.
const CookieJarSite = (() => {
  function lib() {
    if (typeof tldts === 'undefined') throw new Error('tldts bundle not loaded');
    return tldts;
  }

  // Lowercase host from a URL, host, host:port or cookie domain; null if unusable.
  function hostOf(input) {
    if (typeof input !== 'string') return null;
    let s = input.trim().toLowerCase();
    if (!s) return null;
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(s);
    if (scheme) {
      if (scheme[1] !== 'http' && scheme[1] !== 'https') return null;
      s = s.slice(scheme[0].length).split(/[/?#]/)[0];
      s = s.slice(s.lastIndexOf('@') + 1);
    } else if (/^(about|chrome|chrome-extension|data|javascript|blob|file|mailto):/.test(s)) {
      return null;
    }
    let host;
    if (s.startsWith('[')) {
      const end = s.indexOf(']');
      if (end < 0) return null;
      host = s.slice(1, end);
    } else if ((s.match(/:/g) || []).length > 1) {
      host = s; // bare IPv6, never split on ':'
    } else {
      host = s.split(/[/?#]/)[0].replace(/:\d*$/, '');
    }
    host = host.replace(/^\.+/, '').replace(/\.+$/, '');
    if (!host || /[\s/\\]/.test(host)) return null;
    return host;
  }

  function parseIPv4(h) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!m) return null;
    const o = m.slice(1).map(Number);
    return o.every((n) => n <= 255) ? o : null;
  }

  // Expands an IPv6 literal to 8 hextet numbers; null if malformed.
  function parseIPv6(h) {
    if (!h.includes(':')) return null;
    let s = h;
    const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (tail) {
      const v4 = parseIPv4(tail[1]);
      if (!v4) return null;
      s = s.slice(0, -tail[1].length) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
    }
    const halves = s.split('::');
    if (halves.length > 2) return null;
    const part = (x) => (x === '' ? [] : x.split(':'));
    const head = part(halves[0]);
    const rest = halves.length === 2 ? part(halves[1]) : [];
    let groups;
    if (halves.length === 2) {
      const fill = 8 - head.length - rest.length;
      if (fill < 1) return null;
      groups = [...head, ...Array(fill).fill('0'), ...rest];
    } else {
      groups = head;
    }
    if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
    return groups.map((g) => parseInt(g, 16));
  }

  const isIp = (host) => lib().parse(host).isIp === true;

  function siteOf(input) {
    const host = hostOf(input);
    if (!host) return null;
    if (isIp(host)) return host;
    return lib().getDomain(host, { allowPrivateDomains: true }) ?? host;
  }

  function sameSite(a, b) {
    const x = siteOf(a);
    return x !== null && x === siteOf(b);
  }

  function isLocalIPv4(o) {
    return o[0] === 127 || o[0] === 10 ||
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
      (o[0] === 192 && o[1] === 168) ||
      (o[0] === 169 && o[1] === 254);
  }

  function isLocalIPv6(g) {
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) { // IPv4-mapped
      return isLocalIPv4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
    }
    return (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xfe00) === 0xfc00;
  }

  function isLocal(input) {
    const host = hostOf(input);
    if (!host) return false;
    const v4 = parseIPv4(host);
    if (v4) return isLocalIPv4(v4);
    const v6 = parseIPv6(host);
    if (v6) return isLocalIPv6(v6);
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
    return !host.includes('.');
  }

  function isPublic(input) {
    const host = hostOf(input);
    if (!host || isLocal(host) || isIp(host)) return false;
    return !/(^|\.)(internal|corp|lan)$/.test(host) && !host.endsWith('.home.arpa') && host !== 'home.arpa';
  }

  // For typed or imported sites: the site to store, or null if it is not one.
  function normaliseSiteInput(text) {
    if (typeof text !== 'string' || text.includes('*')) return null;
    const host = hostOf(text);
    if (!host) return null;
    if (!isIp(host) && !isLocal(host) && lib().getDomain(host, { allowPrivateDomains: true }) === null) return null;
    return siteOf(host);
  }

  return { hostOf, siteOf, sameSite, isLocal, isPublic, normaliseSiteInput };
})();
