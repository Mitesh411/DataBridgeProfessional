const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim() ?? '';

export function apiUrl(path: string): string {
  const baseUrl = configuredApiBaseUrl.replace(/\/+$/, '');
  const apiPath = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${apiPath}`;
}
