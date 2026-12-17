'use strict';

/**
 * Shared non-blocking stdin JSON reader for Antigravity and ZCode lifecycle hooks.
 */
function readStdinJson(timeoutMs = 800) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve({});
    let raw = '';
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      try { process.stdin.destroy(); } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { done(raw ? JSON.parse(raw) : {}); } catch { done({}); }
    }, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65536) {
        clearTimeout(timer);
        try { done(JSON.parse(raw)); } catch { done({}); }
      }
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      try { done(raw ? JSON.parse(raw) : {}); } catch { done({}); }
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      done({});
    });
  });
}

module.exports = { readStdinJson };
