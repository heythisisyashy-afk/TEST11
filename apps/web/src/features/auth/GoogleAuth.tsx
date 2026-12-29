import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';

/**
 * Google sign-in button ("Continue with Google" / "Sign up with Google").
 *
 * The API tells us at runtime (GET /api/auth/providers) whether Google OAuth is configured, so enabling
 * it only requires setting GOOGLE_CLIENT_ID in the server .env and restarting the API — no web rebuild.
 * When enabled we load Google Identity Services and render Google's official button; when it is not
 * configured yet we render a matching button that explains what is missing instead of doing nothing.
 */

interface ProvidersResponse {
  google: { enabled: boolean; clientId: string | null };
}

interface GoogleCredentialResponse {
  credential?: string;
  select_by?: string;
}

interface GoogleIdentityServices {
  accounts: {
    id: {
      initialize: (config: {
        client_id: string;
        callback: (response: GoogleCredentialResponse) => void;
        ux_mode?: 'popup' | 'redirect';
        auto_select?: boolean;
        cancel_on_tap_outside?: boolean;
        itp_support?: boolean;
      }) => void;
      renderButton: (
        parent: HTMLElement,
        options: {
          type?: 'standard' | 'icon';
          theme?: 'outline' | 'filled_blue' | 'filled_black';
          size?: 'large' | 'medium' | 'small';
          text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
          shape?: 'rectangular' | 'pill' | 'circle' | 'square';
          logo_alignment?: 'left' | 'center';
          width?: number;
        },
      ) => void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentityServices;
  }
}

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
let gisLoad: Promise<void> | null = null;

function loadGoogleIdentityServices(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!gisLoad) {
    gisLoad = new Promise<void>((resolve, reject) => {
      let script = document.querySelector<HTMLScriptElement>('script[data-restro-gis]');
      if (!script) {
        script = document.createElement('script');
        script.src = GIS_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        script.dataset.restroGis = 'true';
        document.head.appendChild(script);
      }
      const done = () => (window.google?.accounts?.id ? resolve() : reject(new Error('Google Identity Services did not initialise.')));
      if (window.google?.accounts?.id) return resolve();
      script.addEventListener('load', done, { once: true });
      script.addEventListener('error', () => { gisLoad = null; reject(new Error('Could not load Google sign-in. Check your connection or ad-blocker.')); }, { once: true });
    });
  }
  return gisLoad;
}

/** Client-side decode of the (server-verified) Google credential, used only to prefill the signup form. */
export function decodeGoogleCredential(credential: string): { email?: string; name?: string; picture?: string } {
  try {
    const part = credential.split('.')[1];
    if (!part) return {};
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    const json = JSON.parse(new TextDecoder().decode(bytes)) as { email?: unknown; name?: unknown; picture?: unknown };
    return {
      email: typeof json.email === 'string' ? json.email.toLowerCase() : undefined,
      name: typeof json.name === 'string' ? json.name : undefined,
      picture: typeof json.picture === 'string' ? json.picture : undefined,
    };
  } catch {
    return {};
  }
}

export function GoogleGlyph({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303C33.654 32.657 29.223 36 24 36c-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
      <path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z" />
      <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238C29.211 35.091 26.715 36 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z" />
      <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303c-.792 2.237-2.231 4.166-4.087 5.571l6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z" />
    </svg>
  );
}

export interface GoogleAuthButtonProps {
  /** 'continue_with' on the sign-in page, 'signup_with' on the registration page. */
  text?: 'continue_with' | 'signup_with';
  onCredential: (credential: string) => void | Promise<void>;
  /** Shown when the provider is not configured or Google's script could not load. */
  onUnavailable?: (reason: string) => void;
  /** Hides the button (e.g. while a request is in flight) without unmounting it. */
  disabled?: boolean;
  busy?: boolean;
}

export function GoogleAuthButton({ text = 'continue_with', onCredential, onUnavailable, disabled = false, busy = false }: GoogleAuthButtonProps) {
  const [provider, setProvider] = useState<'loading' | 'enabled' | 'disabled' | 'unavailable'>('loading');
  const [clientId, setClientId] = useState<string | null>(null);
  const [gisError, setGisError] = useState<string | null>(null);
  const gisContainer = useRef<HTMLDivElement | null>(null);
  const credentialHandler = useRef(onCredential);
  credentialHandler.current = onCredential;

  const fallbackLabel = text === 'signup_with' ? 'Sign up with Google' : 'Continue with Google';

  useEffect(() => {
    let cancelled = false;
    api<ProvidersResponse>('/api/auth/providers', { auth: false })
      .then((data) => {
        if (cancelled) return;
        if (data.google?.enabled && data.google.clientId) {
          setClientId(data.google.clientId);
          setProvider('enabled');
        } else {
          setProvider('disabled');
        }
      })
      .catch(() => { if (!cancelled) setProvider('disabled'); });
    return () => { cancelled = true; };
  }, []);

  const renderGoogleButton = useCallback(async () => {
    if (provider !== 'enabled' || !clientId) return;
    try {
      await loadGoogleIdentityServices();
      const container = gisContainer.current;
      const gis = window.google?.accounts?.id;
      if (!container || !gis) throw new Error('Google Identity Services is unavailable.');
      gis.initialize({
        client_id: clientId,
        callback: (response) => {
          if (response.credential) void credentialHandler.current(response.credential);
        },
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      container.innerHTML = '';
      const width = Math.max(220, Math.min(container.parentElement?.clientWidth ?? 320, 400));
      gis.renderButton(container, { type: 'standard', theme: 'filled_black', size: 'large', text, shape: 'pill', logo_alignment: 'center', width });
      setGisError(null);
    } catch (error) {
      setGisError(error instanceof Error ? error.message : 'Could not load Google sign-in.');
      setProvider('unavailable');
    }
  }, [provider, clientId, text]);

  useEffect(() => { void renderGoogleButton(); }, [renderGoogleButton]);

  if (provider === 'loading') {
    return <div className="flex h-11 w-full items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-xs font-semibold text-white/35">Checking Google sign-in…</div>;
  }

  if (provider === 'enabled') {
    return (
      <div className="relative">
        <div ref={gisContainer} className={`flex min-h-11 w-full justify-center overflow-hidden rounded-full [color-scheme:dark] ${disabled || busy ? 'pointer-events-none opacity-60' : ''}`} aria-label={fallbackLabel} />
        {busy && <span className="pointer-events-none absolute inset-0 grid place-items-center text-xs font-semibold text-white/70">Signing in with Google…</span>}
      </div>
    );
  }

  const unavailableReason = provider === 'unavailable'
    ? (gisError ?? 'Could not load Google sign-in. Check your connection and try again.')
    : 'Google sign-in is not switched on for this site yet. Add a Google OAuth Client ID (GOOGLE_CLIENT_ID) to the API configuration to enable it.';

  return (
    <button
      type="button"
      onClick={() => onUnavailable?.(unavailableReason)}
      disabled={disabled || busy}
      className="group flex h-11 w-full items-center justify-center gap-2.5 rounded-full border border-white/15 bg-white/[0.06] px-4 text-sm font-semibold text-white/85 transition hover:border-white/30 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ember-400/60 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span className="grid h-6 w-6 place-items-center rounded-full bg-white">
        <GoogleGlyph className="h-[15px] w-[15px]" />
      </span>
      <span>{busy ? 'Connecting to Google…' : fallbackLabel}</span>
    </button>
  );
}
