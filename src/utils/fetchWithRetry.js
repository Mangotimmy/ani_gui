// src/utils/fetchWithRetry.js - Lightweight JSON fetch with silent auto-retry & AbortSignal support

function delayWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new DOMException('Aborted', 'AbortError'));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Fetch JSON with silent retry on transient network/5xx/429 errors or unsuccessful API payloads.
 */
export async function fetchJsonWithRetry(url, fetchOptions = {}, { retries = 1, retryDelayMs = 750, requireSuccess = false } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, fetchOptions);
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await delayWithSignal(retryDelayMs * (attempt + 1), fetchOptions.signal);
        continue;
      }
      const data = await res.json();
      if (requireSuccess && data && data.success === false && attempt < retries) {
        await delayWithSignal(retryDelayMs * (attempt + 1), fetchOptions.signal);
        continue;
      }
      return data;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      lastError = err;
      if (attempt < retries) {
        await delayWithSignal(retryDelayMs * (attempt + 1), fetchOptions.signal);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError || new Error('Request failed');
}
