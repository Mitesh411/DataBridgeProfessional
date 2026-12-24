import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {KeyRound, LogOut} from 'lucide-react';
import {apiFetch, getApiToken, onApiTokenChange, setApiToken} from '../api';

type AccessState =
  | {status: 'checking'}
  | {status: 'granted'}
  | {status: 'required'; message: string}
  | {status: 'unavailable'; message: string};

export type ApiAccessControlProps = Record<string, never>;

/**
 * Header control for the API bearer token. The token is validated against a read-only endpoint
 * and kept in sessionStorage only (see src/api.ts).
 */
export function ApiAccessControl(_props: ApiAccessControlProps) {
  const [access, setAccess] = useState<AccessState>({status: 'checking'});
  const [draft, setDraft] = useState('');
  const [hasToken, setHasToken] = useState(() => getApiToken() !== '');

  const checkAccess = useCallback(async () => {
    setAccess({status: 'checking'});
    try {
      const response = await apiFetch('/api/metrics');
      if (response.ok) {
        setAccess({status: 'granted'});
        return;
      }
      const data = (await response.json().catch(() => ({}))) as {message?: string};
      const message = data.message ?? `Access check failed (${response.status}).`;
      setAccess(response.status === 401 || response.status === 403 ? {status: 'required', message} : {status: 'unavailable', message});
    } catch (error) {
      setAccess({status: 'unavailable', message: error instanceof Error ? error.message : 'API is unreachable.'});
    }
  }, []);

  useEffect(() => {
    void checkAccess();
    return onApiTokenChange(() => {
      setHasToken(getApiToken() !== '');
      void checkAccess();
    });
  }, [checkAccess]);

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.trim()) return;
    setApiToken(draft);
    setDraft('');
  };

  if (access.status === 'granted') {
    return (
      <div className="flex items-center gap-2">
        <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
          <KeyRound size={12} aria-hidden="true" />
          {hasToken ? 'API access granted' : 'API open (local development)'}
        </span>
        {hasToken && (
          <button
            type="button"
            onClick={() => setApiToken('')}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
          >
            <LogOut size={12} aria-hidden="true" />
            Sign out
          </button>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={save} className="flex items-center gap-2" aria-label="API access token">
      <label htmlFor="databridge-api-token" className="sr-only">API access token</label>
      <input
        id="databridge-api-token"
        type="password"
        autoComplete="off"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={access.status === 'checking' ? 'Checking access…' : 'API access token'}
        className="w-48 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
      />
      <button
        type="submit"
        disabled={!draft.trim()}
        className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
      >
        Sign in
      </button>
      {access.status !== 'checking' && (
        <span role="status" className="hidden lg:inline max-w-56 truncate text-[11px] text-amber-800" title={access.message}>
          {access.message}
        </span>
      )}
    </form>
  );
}
