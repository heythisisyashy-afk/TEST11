import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { ArrowRight, ChefHat, Eye, EyeOff, Lock, Mail, Phone, QrCode, Sparkles } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { ApiError, api, tokens } from '../../lib/api';
import { Button, Card, Field, Input, useToast } from '../../components/ui';
import { GoogleAuthButton } from './GoogleAuth';

const DEMOS = [
  { label: 'Owner', email: 'owner@spiceroute.dev', password: 'Owner@123', tone: 'bg-ember-100 text-ember-700 dark:bg-ember-900/40 dark:text-ember-300' },
  { label: 'Manager', email: 'manager@spiceroute.dev', password: 'Manager@123', tone: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300' },
  { label: 'Cashier', email: 'cashier@spiceroute.dev', password: 'Cashier@123', tone: 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300' },
  { label: 'Captain', email: 'waiter@spiceroute.dev', password: 'Waiter@123', tone: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' },
  { label: 'Chef', email: 'chef@spiceroute.dev', password: 'Chef@123', tone: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' },
  { label: 'Platform', email: 'admin@restroos.dev', password: 'Admin@123', tone: 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200' },
] as const;

type LoginResponse = { user: unknown; accessToken: string; refreshToken: string };

export default function LoginPage() {
  const { user, ready, refresh } = useAuth();
  const { toast } = useToast();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleHint, setGoogleHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (ready && user) return <Navigate to="/app" replace />;

  const isPhone = (v: string) => /^[+\d\s-]{8,}$/.test(v.trim()) && !v.includes('@');

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!identifier.trim() || !password) {
      setError('Enter your email or phone and password.');
      return;
    }
    setLoading(true);
    try {
      const body = isPhone(identifier)
        ? { phone: identifier.trim(), password }
        : { email: identifier.trim().toLowerCase(), password };
      const data = await api<LoginResponse>('/api/auth/login', { method: 'POST', auth: false, body });
      tokens.set(data.accessToken, data.refreshToken);
      tokens.clearBranch(); // a branch stored by a previous dataset/environment would 403 every next request
      await refresh();
      // Navigate via hard replace to ensure clean state; AuthProvider will see tokens.
      window.location.replace('/app');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not sign in. Check your connection and try again.';
      setError(msg);
      toast('Sign in failed', msg, 'error');
    } finally {
      setLoading(false);
    }
  }

  async function onGoogleCredential(credential: string) {
    setError(null);
    setGoogleHint(null);
    setGoogleBusy(true);
    try {
      const data = await api<LoginResponse>('/api/auth/google', { method: 'POST', auth: false, body: { credential } });
      tokens.set(data.accessToken, data.refreshToken);
      tokens.clearBranch();
      await refresh();
      window.location.replace('/app');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not sign in with Google. Check your connection and try again.';
      setError(msg);
      toast('Google sign-in failed', msg, 'error');
    } finally {
      setGoogleBusy(false);
    }
  }

  function fillDemo(d: (typeof DEMOS)[number]) {
    setIdentifier(d.email);
    setPassword(d.password);
    setError(null);
  }

  return (
    <div className="login-page min-h-screen bg-ink-950 text-white">
      {/* Login is always a dark surface, so field styling is scoped here instead of relying on the global theme class. */}
      <style>{`
        .login-page .input {
          background-color: rgba(255, 255, 255, 0.06);
          border-color: rgba(255, 255, 255, 0.16);
          color: #ffffff;
          caret-color: #fb923c;
          color-scheme: dark;
        }
        .login-page .input:hover { border-color: rgba(255, 255, 255, 0.28); }
        .login-page .input:focus {
          background-color: rgba(255, 255, 255, 0.09);
          border-color: #fb923c;
        }
        .login-page .input::placeholder { color: rgba(255, 255, 255, 0.38); }
        .login-page .input:-webkit-autofill,
        .login-page .input:-webkit-autofill:hover,
        .login-page .input:-webkit-autofill:focus {
          -webkit-text-fill-color: #ffffff;
          caret-color: #ffffff;
          box-shadow: inset 0 0 0 1000px #1b2536;
          transition: background-color 9999s ease-in-out 0s;
        }
        .login-page .label { color: rgba(255, 255, 255, 0.7); }
      `}</style>
      <div className="mx-auto grid min-h-screen max-w-[1400px] lg:grid-cols-2">
        {/* Brand panel */}
        <div className="relative hidden overflow-hidden lg:flex lg:flex-col lg:justify-between">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,_rgba(249,115,22,0.35),_transparent_50%),radial-gradient(ellipse_at_bottom_right,_rgba(16,185,129,0.18),_transparent_45%)]" />
          <div className="absolute inset-0 opacity-20" style={{ backgroundImage: 'linear-gradient(rgba(255,255,255,.06) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.06) 1px, transparent 1px)', backgroundSize: '48px 48px' }} />
          <div className="relative p-10">
            <Link to="/" className="inline-flex items-center gap-3">
              <div className="grid h-11 w-11 place-items-center rounded-2xl bg-ember-500 font-display text-xl font-black">R</div>
              <div>
                <p className="font-display text-2xl font-extrabold tracking-tight">RestroOS</p>
                <p className="text-xs font-semibold uppercase tracking-[0.25em] text-white/50">Restaurant operations</p>
              </div>
            </Link>
          </div>

          <div className="relative px-10 pb-6">
            <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-white/80 backdrop-blur">
              <Sparkles className="h-3.5 w-3.5 text-ember-400" /> Built for the rush hour
            </p>
            <h1 className="mt-6 max-w-lg font-display text-5xl font-extrabold leading-[1.05] tracking-tight">
              Run every table, ticket &amp; tab
              <span className="text-ember-400"> in one flow.</span>
            </h1>
            <p className="mt-5 max-w-md text-base leading-relaxed text-white/65">
              QR ordering, POS, kitchen display, inventory and insights — synced in real time so your team stays calm when the floor is full.
            </p>

            <div className="mt-10 grid max-w-md grid-cols-2 gap-4">
              {[
                { icon: <QrCode className="h-5 w-5" />, title: 'QR to kitchen', desc: 'Guests order. Tickets land instantly.' },
                { icon: <ChefHat className="h-5 w-5" />, title: 'Live KDS', desc: 'Stations, statuses, zero shouting.' },
              ].map((f) => (
                <div key={f.title} className="rounded-2xl border border-white/10 bg-white/5 p-4 backdrop-blur">
                  <div className="mb-3 grid h-10 w-10 place-items-center rounded-xl bg-ember-500/20 text-ember-300">{f.icon}</div>
                  <p className="font-semibold">{f.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-white/55">{f.desc}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="relative flex items-center justify-between border-t border-white/10 px-10 py-6 text-xs text-white/40">
            <span>© {new Date().getFullYear()} RestroOS</span>
            <span className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-mint-400" />Secure tenant-scoped access</span>
          </div>
        </div>

        {/* Form panel */}
        <div className="flex items-center justify-center px-5 py-10 sm:px-10">
          <div className="w-full max-w-md">
            <div className="mb-8 lg:hidden">
              <Link to="/" className="inline-flex items-center gap-2">
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-ember-500 font-display text-lg font-black">R</div>
                <span className="font-display text-xl font-extrabold">RestroOS</span>
              </Link>
            </div>

            <div className="mb-8">
              <p className="text-sm font-semibold text-ember-400">Welcome back</p>
              <h2 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-white">Sign in to your workspace</h2>
              <p className="mt-2 text-sm text-white/55">Use your staff or owner account to manage service.</p>
            </div>

            <Card className="border-white/10 bg-white/[0.04] p-6 shadow-2xl backdrop-blur dark:border-white/10 dark:bg-white/[0.04]">
              <form onSubmit={onSubmit} className="space-y-4">
                <Field label="Email or phone">
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400">
                      {isPhone(identifier) ? <Phone className="h-4 w-4" /> : <Mail className="h-4 w-4" />}
                    </span>
                    <Input
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="owner@restaurant.com"
                      autoComplete="username"
                      className="pl-10"
                      required
                    />
                  </div>
                </Field>
                <Field label="Password">
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><Lock className="h-4 w-4" /></span>
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      className="pl-10 pr-10"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-200"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                {error && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200" role="alert">
                    {error}
                  </div>
                )}

                <Button type="submit" full loading={loading} size="lg" icon={<ArrowRight className="h-4 w-4" />}>
                  Sign in
                </Button>
              </form>

              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-white/10" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-white/35">or</span>
                <div className="h-px flex-1 bg-white/10" />
              </div>
              <GoogleAuthButton
                text="continue_with"
                onCredential={onGoogleCredential}
                busy={googleBusy}
                disabled={loading}
                onUnavailable={(reason) => {
                  setGoogleHint(reason);
                  toast('Google sign-in unavailable', reason, 'info');
                }}
              />
              {googleHint && (
                <p className="mt-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs leading-relaxed text-white/55" role="status">
                  {googleHint}
                </p>
              )}

              {/* Demo credentials belong to the local development seed only; production builds never show them. */}
              {import.meta.env.DEV && (
                <div className="mt-6">
                  <div className="flex items-center gap-3">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-white/35">Demo quick fill</span>
                    <div className="h-px flex-1 bg-white/10" />
                  </div>
                  <p className="mt-3 text-xs text-white/45">Pick a role to prefill credentials (development seed).</p>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {DEMOS.map((d) => (
                      <button
                        key={d.email}
                        type="button"
                        onClick={() => fillDemo(d)}
                        className="group rounded-xl border border-white/10 bg-white/5 px-2 py-2.5 text-left transition hover:border-ember-500/40 hover:bg-white/10"
                      >
                        <span className={`inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-bold ${d.tone}`}>{d.label}</span>
                        <p className="mt-1 truncate text-[11px] text-white/50 group-hover:text-white/70">{d.email.split('@')[0]}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Card>

            <p className="mt-6 text-center text-sm text-white/50">
              New to RestroOS?{' '}
              <Link to="/register" className="font-semibold text-ember-400 hover:text-ember-300">Create a restaurant account</Link>
            </p>
            <p className="mt-3 text-center text-xs text-white/30">
              By signing in you agree to operate within your assigned tenant &amp; role permissions.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
