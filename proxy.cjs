'use strict';
const http = require('node:http');
const DEFAULT_PORTS = Object.freeze([3000, 5173, 8000, 8080]);
const TYPES = new Set(['text/html','text/plain','text/css','image/png','image/jpeg','image/webp','image/gif','image/avif']);
const redirections = new Set([301,302,303,307,308]);

function validatePorts(list = DEFAULT_PORTS) {
  if (!Array.isArray(list) || list.length > 64 || !list.every(n => Number.isInteger(n) && n > 0 && n <= 65535)) throw Error('allowedPorts must contain up to 64 valid numeric ports.');
  return new Set(list);
}
function parseURL(raw, ports) {
  // Check the literal authority before WHATWG normalization of IP spellings.
  if (typeof raw !== 'string' || raw.length > 4096 || /[\x00-\x20\x7f\\]/.test(raw) || !/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})(?:[/?#]|$)/.test(raw)) throw Error('Use http://127.0.0.1:<allowed-port>/.');
  const url = new URL(raw);
  if (!ports.has(Number(url.port || 80))) throw Error('Port is not in allowedPorts.');
  url.hash = '';
  return url;
}
function hop(url, signal, maxBytes) {
  return new Promise((resolve, reject) => {
    // Never resolve user-supplied names, consult HTTP_PROXY, or copy request headers.
    const req = http.get({hostname:'127.0.0.1', port:Number(url.port || 80), path:url.pathname+url.search, agent:false, signal, maxHeaderSize:16384, headers:{'Accept-Encoding':'identity'}}, res => {
      const fail = message => { reject(Error(message)); res.destroy(); };
      res.on('error', reject);
      if (redirections.has(res.statusCode)) {
        if (!res.headers.location) return fail('Missing redirect target.');
        resolve({location:res.headers.location}); res.destroy(); return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) return fail(`Upstream returned HTTP ${res.statusCode}.`);
      if (res.headers['content-encoding'] && res.headers['content-encoding'].toLowerCase() !== 'identity') return fail('Unsupported upstream compression.');
      const mime = (res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!TYPES.has(mime)) return fail('Unsupported resource type.');
      if (Number(res.headers['content-length']) > maxBytes) return fail('Preview resource is too large.');
      const chunks = []; let total = 0;
      res.on('data', chunk => { total += chunk.length; if (total > maxBytes) return fail('Preview resource is too large.'); chunks.push(chunk); });
      res.once('end', () => resolve({url:url.href, mime, bodyBase64:Buffer.concat(chunks).toString('base64')}));
    });
    req.on('error', reject);
    req.on('upgrade', (_res, socket) => { socket.destroy(); reject(Error('Upgrades are unsupported.')); });
  });
}
function createReader(allowedPorts, {maxBytes=1024*1024, timeoutMs=5000, concurrency=8}={}) {
  const ports = validatePorts(allowedPorts); let active = 0;
  return async function read(raw, signal) {
    let url = parseURL(raw, ports);
    if (active >= concurrency) throw Error('Too many concurrent preview requests.');
    const deadline = AbortSignal.timeout(timeoutMs);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    active++;
    try {
      for (let redirects = 0;; redirects++) {
        const result = await hop(url, stop, maxBytes);
        if (!result.location) return result;
        if (redirects === 3) throw Error('Too many redirects.');
        const next = new URL(result.location, url);
        if (next.origin !== url.origin || next.username || next.password || next.href.length > 4096) throw Error('Redirect outside preview origin.');
        next.hash = ''; url = next;
      }
    } catch (error) {
      if (deadline.aborted) throw Error('Preview request timed out.');
      throw error;
    } finally { active--; }
  };
}
module.exports = {createReader, DEFAULT_PORTS};
