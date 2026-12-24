const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim() ?? '';
const TOKEN_STORAGE_KEY = 'databridge-api-token';
const TOKEN_EVENT = 'databridge-api-token-changed';

export function apiUrl(path: string): string {
  const baseUrl = configuredApiBaseUrl.replace(/\/+$/, '');
  const apiPath = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${apiPath}`;
}

/**
 * The API access token is kept in sessionStorage (cleared when the tab closes) so it survives
 * reloads during an active migration, but is never written to localStorage or URLs.
 */
export function getApiToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setApiToken(token: string): void {
  const value = token.trim();
  try {
    if (value) window.sessionStorage.setItem(TOKEN_STORAGE_KEY, value);
    else window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Storage may be unavailable (private mode); the token then lasts only for this call.
  }
  window.dispatchEvent(new Event(TOKEN_EVENT));
}

export function onApiTokenChange(listener: () => void): () => void {
  window.addEventListener(TOKEN_EVENT, listener);
  return () => window.removeEventListener(TOKEN_EVENT, listener);
}

/** fetch() against the API with the bearer token attached. */
export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getApiToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(apiUrl(path), {...init, headers});
}

/** Downloads an authenticated API response as a file (links cannot carry the bearer token). */
export async function downloadApiFile(path: string, filename: string): Promise<{ok: true} | {ok: false; message: string}> {
  try {
    const response = await apiFetch(path);
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as {message?: string};
      return {ok: false, message: data.message ?? `Download failed (${response.status}).`};
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return {ok: true};
  } catch (error) {
    return {ok: false, message: error instanceof Error ? error.message : 'Download failed.'};
  }
}
