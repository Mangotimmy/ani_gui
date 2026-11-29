// server/services/networkOptions.js - Runtime network overrides (HTTPS proxy) for the Express backend.
//
// The Electron main process mirrors the user's proxy settings into ANIFLIX_PROXY_URL before the
// backend starts. server/index.js calls applyRuntimeNetworkOptions() once at boot so every
// `fetch()` in the resolver/sources goes through the configured proxy (undici ProxyAgent).
//
// NOTE: dnsFallback.js installs its own lossy-DNS-aware Agent as the global dispatcher; this module
// captures and restores it when the proxy is removed, and is intentionally NOT imported by
// dnsFallback (server/index.js decides the boot order).

let previousDispatcher = null;
let activeProxyUrl = '';

function normalizeProxyUrl(raw = '') {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) return '';
  try {
    // Throws on malformed URLs so we never install a broken dispatcher.
    return new URL(value).toString();
  } catch {
    return '';
  }
}

function redactProxyUrl(url = '') {
  return String(url).replace(/\/\/[^/@]*@/, '//***@');
}

/**
 * Apply ANIFLIX_PROXY_URL to the global fetch dispatcher.
 * - Empty/unset => restores the previous dispatcher (e.g. dnsFallback's Agent).
 * - Invalid URL  => keeps the current dispatcher and reports an error.
 * Never throws; returns { applied, proxyUrl, error? }.
 */
export async function applyRuntimeNetworkOptions() {
  const rawProxyUrl = process.env.ANIFLIX_PROXY_URL || '';
  const proxyUrl = normalizeProxyUrl(rawProxyUrl);

  try {
    const undici = await import('undici');
    const { setGlobalDispatcher, getGlobalDispatcher } = undici;

    if (!proxyUrl) {
      if (previousDispatcher) {
        setGlobalDispatcher(previousDispatcher);
        previousDispatcher = null;
        activeProxyUrl = '';
        console.log('[Network] Proxy disabled, restored previous fetch dispatcher.');
      }
      return { applied: false, proxyUrl: '' };
    }

    if (previousDispatcher && activeProxyUrl === proxyUrl) {
      return { applied: true, proxyUrl, reused: true };
    }

    const { ProxyAgent } = undici;
    if (typeof ProxyAgent !== 'function') {
      throw new Error('undici ProxyAgent is unavailable in this runtime');
    }

    if (!previousDispatcher) {
      previousDispatcher = getGlobalDispatcher();
    }
    setGlobalDispatcher(new ProxyAgent(proxyUrl));
    activeProxyUrl = proxyUrl;
    console.log(`[Network] Runtime HTTPS proxy enabled: ${redactProxyUrl(proxyUrl)}`);
    return { applied: true, proxyUrl };
  } catch (err) {
    console.warn('[Network] Failed to apply runtime network options:', err?.message || err);
    return { applied: false, proxyUrl, error: err?.message || String(err) };
  }
}

/**
 * Return the proxy URL currently applied by this module (empty when direct connection).
 */
export function getActiveProxyUrl() {
  return activeProxyUrl;
}

export default { applyRuntimeNetworkOptions, getActiveProxyUrl };
