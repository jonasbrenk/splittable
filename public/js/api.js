// JSON calls to the Worker. Throws ApiError (with status) for server answers, TypeError when offline (or, with
// `timeout` ms, when no answer came in time).
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = 'GET', body, timeout = 0 } = {}) {
  const abort = timeout ? new AbortController() : null;
  const timer = abort && setTimeout(() => abort.abort(), timeout);
  let res;
  let data;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      signal: abort?.signal,
    });
    data = await res.json().catch(() => ({}));
  } catch {
    throw new TypeError('offline');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Fehler');
  return data;
}
