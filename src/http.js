// Small HTTP helpers shared by the Worker.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** `headers`: an object; a list as value (cookies) sends one header each. */
export function json(data, { headers = {}, ...init } = {}) {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) for (const x of v) h.append(k, x);
    else h.set(k, v);
  }
  return new Response(JSON.stringify(data), { ...init, headers: h });
}

export async function body(request, max = 8_000_000) {
  const len = Number(request.headers.get('content-length') ?? 0);
  if (len > max) throw new HttpError(413, 'Zu groß');
  const text = await request.text();
  if (text.length > max) throw new HttpError(413, 'Zu groß');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Ungültig');
  }
}

export function cookie(request, name) {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}
