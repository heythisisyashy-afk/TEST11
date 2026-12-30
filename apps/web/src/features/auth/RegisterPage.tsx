import { useMemo, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, CheckCircle2, Eye, EyeOff, Lock, Mail, Phone, ShieldCheck, Sparkles, User } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { ApiError, api, tokens } from '../../lib/api';
import { Button, Card, Field, Input, useToast } from '../../components/ui';
import { GoogleAuthButton, GoogleGlyph, decodeGoogleCredential } from './GoogleAuth';

type RegisterResponse = { user: unknown; restaurantId: string; accessToken: string; refreshToken: string };

const slugify = (value: string) => value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export default function RegisterPage() {
  const { user, ready, refresh } = useAuth();
  const { toast } = useToast();
  const [restaurantName, setRestaurantName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [gstin, setGstin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleCredential, setGoogleCredential] = useState<string | null>(null);
  const [googleHint, setGoogleHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const usingGoogle = Boolean(googleCredential);

  const effectiveSlug = slugTouched ? slugify(slug) : slugify(restaurantName);
  const passwordChecks = useMemo(() => [
    { label: 'At least 8 characters', ok: password.length >= 8 },
    { label: 'A number', ok: /\d/.test(password) },
    { label: 'Upper & lower case', ok: /[a-z]/.test(password) && /[A-Z]/.test(password) },
  ], [password]);

  if (ready && user) return <Navigate to="/app" replace />;

  function onGoogleCredential(credential: string) {
    const profile = decodeGoogleCredential(credential);
    setGoogleCredential(credential);
    setGoogleHint(null);
    setError(null);
    setPassword('');
    if (profile.email) setEmail(profile.email);
    if (profile.name) setOwnerName(profile.name);
    toast('Google account connected', profile.email ? `${profile.email} will own this workspace.` : 'Fill in your restaurant details to finish creating it.');
  }

  function clearGoogle() {
    setGoogleCredential(null);
    setEmail('');
    setError(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!restaurantName.trim() || restaurantName.trim().length < 2) { setError('Enter your restaurant name.'); return; }
    if (!/^[a-z0-9-]{2,60}$/.test(effectiveSlug)) { setError('Restaurant URL can only use lowercase letters, numbers and hyphens.'); return; }
    if (!ownerName.trim() || ownerName.trim().length < 2) { setError('Enter the owner’s full name.'); return; }
    if (!usingGoogle && !/^\S+@\S+\.\S+$/.test(email.trim())) { setError('Enter a valid email address.'); return; }
    if (phone.replace(/\D/g, '').length < 10) { setError('Enter a valid phone number with at least 10 digits.'); return; }
    if (!usingGoogle && password.length < 8) { setError('Password must be at least 8 characters long.'); return; }
    setLoading(true);
    try {
      const data = usingGoogle
        ? await api<RegisterResponse>('/api/auth/google/register', {
            method: 'POST', auth: false,
            body: {
              credential: googleCredential, restaurantName: restaurantName.trim(), slug: effectiveSlug,
              phone: phone.trim(), gstin: gstin.trim() || undefined,
            },
          })
        : await api<RegisterResponse>('/api/auth/register', {
            method: 'POST', auth: false,
            body: {
              restaurantName: restaurantName.trim(), slug: effectiveSlug, ownerName: ownerName.trim(),
              email: email.trim().toLowerCase(), phone: phone.trim(), password, gstin: gstin.trim() || undefined,
            },
          });
      tokens.set(data.accessToken, data.refreshToken);
      tokens.clearBranch(); // a branch stored by a previous dataset/environment would 403 every next request
      await refresh();
      toast('Welcome to RestroOS!', `${restaurantName.trim()} is ready — your first branch has been created.`);
      window.location.replace('/app/dashboard');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not create your account. Please try again.';
      setError(msg);
      toast('Registration failed', msg, 'error');
      if (usingGoogle && err instanceof ApiError && err.code === 'GOOGLE_ACCOUNT_EXISTS') setGoogleCredential(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="register-page min-h-screen bg-ink-950 text-white">
      {/* Registration is always a dark surface, so field styling is scoped here instead of relying on the global theme class. */}
      <style>{`
        .register-page .input {
          background-color: rgba(255, 255, 255, 0.06);
          border-color: rgba(255, 255, 255, 0.16);
          color: #ffffff;
          caret-color: #fb923c;
          color-scheme: dark;
        }
        .register-page .input:hover { border-color: rgba(255, 255, 255, 0.28); }
        .register-page .input:focus {
          background-color: rgba(255, 255, 255, 0.09);
          border-color: #fb923c;
        }
        .register-page .input::placeholder { color: rgba(255, 255, 255, 0.38); }
        .register-page .input:-webkit-autofill,
        .register-page .input:-webkit-autofill:hover,
        .register-page .input:-webkit-autofill:focus {
          -webkit-text-fill-color: #ffffff;
          caret-color: #ffffff;
          box-shadow: inset 0 0 0 1000px #1b2536;
          transition: background-color 9999s ease-in-out 0s;
        }
        .register-page .label { color: rgba(255, 255, 255, 0.7); }
        .register-page .input-group {
          background-color: rgba(255, 255, 255, 0.06);
          border-color: rgba(255, 255, 255, 0.16);
        }
        .register-page .input-group:hover { border-color: rgba(255, 255, 255, 0.28); }
        .register-page .input-group:focus-within {
          background-color: rgba(255, 255, 255, 0.09);
          border-color: #fb923c;
        }
        .register-page .input-group > span { color: rgba(255, 255, 255, 0.45); border-color: rgba(255, 255, 255, 0.14); }
      `}</style>
      <div className="mx-auto grid min-h-screen max-w-[1400px] lg:grid-cols-[minmax(0,420px)_1fr]">
        {/* brand panel */}
        <div className="relative hidden overflow-hidden lg:flex lg:flex-col lg:justify-between">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_left,_rgba(249,115,22,0.35),_transparent_55%),radial-gradient(ellipse_at_top_right,_rgba(16,185,129,0.18),_transparent_45%)]" />
          <div className="absolute inset-0 opacity-20" style={{ backgroundImage: 'linear-gradient(rgba(255,255,255,.06) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.06) 1px, transparent 1px)', backgroundSize: '48px 48px' }} />
          <div className="relative p-10">
            <Link to="/" className="inline-flex items-center gap-3">
              <div className="grid h-11 w-11 place-items-center rounded-2xl bg-ember-500 font-display text-xl font-black">R</div>
              <div>
                <p className="font-display text-2xl font-extrabold tracking-tight">RestroOS</p>
                <p className="text-xs font-semibold uppercase tracking-[0.25em] text-white/50">Restaurant OS</p>
              </div>
            </Link>
          </div>
          <div className="relative px-10 pb-8">
            <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-white/80 backdrop-blur"><Sparkles className="h-3.5 w-3.5 text-ember-400" />Free 14-day trial · No card required</p>
            <h1 className="mt-6 font-display text-4xl font-extrabold leading-[1.08] tracking-tight">Launch your restaurant on <span className="text-ember-400">RestroOS</span> in minutes.</h1>
            <ul className="mt-8 space-y-4 text-sm text-white/75">
              {[
                { icon: <ShieldCheck className="h-4 w-4" />, text: 'Isolated workspace for every restaurant — your data stays yours' },
                { icon: <CheckCircle2 className="h-4 w-4" />, text: 'First outlet, default menu categories and tax setup created automatically' },
                { icon: <Sparkles className="h-4 w-4" />, text: 'QR ordering, POS, KDS, inventory, CRM, reservations & AI insights included' },
              ].map((item) => (
                <li key={item.text} className="flex items-start gap-3"><span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-ember-500/20 text-ember-300">{item.icon}</span>{item.text}</li>
              ))}
            </ul>
          </div>
          <div className="relative border-t border-white/10 px-10 py-6 text-xs text-white/40">© {new Date().getFullYear()} RestroOS · Built for independent restaurants &amp; chains</div>
        </div>

        {/* form */}
        <div className="flex items-center justify-center px-5 py-10 sm:px-10">
          <div className="w-full max-w-xl">
            <div className="mb-6 flex items-center justify-between lg:hidden">
              <Link to="/" className="inline-flex items-center gap-2">
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-ember-500 font-display text-lg font-black">R</div>
                <span className="font-display text-xl font-extrabold">RestroOS</span>
              </Link>
              <Link to="/login" className="text-sm font-semibold text-ember-400">Sign in</Link>
            </div>

            <div className="mb-7">
              <p className="text-sm font-semibold text-ember-400">Get started</p>
              <h2 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-white">Create your restaurant account</h2>
              <p className="mt-2 text-sm text-white/55">You’ll be the owner of a brand-new workspace. You can invite your team right after.</p>
            </div>

            <Card className="border-white/10 bg-white/[0.04] p-6 shadow-2xl backdrop-blur dark:border-white/10 dark:bg-white/[0.04]">
              {usingGoogle ? (
                <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-mint-400/25 bg-mint-400/10 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white"><GoogleGlyph className="h-4 w-4" /></span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white">Signing up with Google</p>
                      <p className="truncate text-xs text-white/55">{email || 'Google account'} · no password needed</p>
                    </div>
                  </div>
                  <button type="button" onClick={clearGoogle} className="self-start rounded-lg px-2 py-1 text-xs font-semibold text-white/60 underline-offset-2 hover:text-white hover:underline sm:self-auto">Use a different account</button>
                </div>
              ) : (
                <div className="mb-5">
                  <GoogleAuthButton
                    text="signup_with"
                    onCredential={onGoogleCredential}
                    disabled={loading}
                    onUnavailable={(reason) => { setGoogleHint(reason); toast('Google sign-up unavailable', reason, 'info'); }}
                  />
                  {googleHint && <p className="mt-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs leading-relaxed text-white/55" role="status">{googleHint}</p>}
                  <div className="mt-5 flex items-center gap-3">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-white/35">or sign up with email</span>
                    <div className="h-px flex-1 bg-white/10" />
                  </div>
                </div>
              )}
              <form onSubmit={onSubmit} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Restaurant name">
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><Building2 className="h-4 w-4" /></span>
                      <Input value={restaurantName} onChange={(e) => { setRestaurantName(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }} placeholder="e.g. Spice Route Kitchen" className="pl-10" autoComplete="organization" required />
                    </div>
                  </Field>
                  <Field label="Workspace URL" hint="Used in your dashboard address; lowercase letters, numbers & hyphens.">
                    <div className="input-group flex items-center overflow-hidden rounded-xl border transition focus-within:ring-4 focus-within:ring-ember-400/10">
                      <span className="hidden shrink-0 border-r px-3 py-2.5 text-xs font-semibold sm:block">restroos /</span>
                      <input value={slugTouched ? slug : effectiveSlug} onChange={(e) => { setSlugTouched(true); setSlug(slugify(e.target.value)); }} placeholder="spice-route" className="w-full bg-transparent px-3 py-2.5 text-sm text-white caret-ember-400 outline-none placeholder:text-white/40" />
                    </div>
                  </Field>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Owner full name">
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><User className="h-4 w-4" /></span>
                      <Input value={ownerName} onChange={(e) => setOwnerName(e.target.value)} placeholder="Your name" className="pl-10" autoComplete="name" required />
                    </div>
                  </Field>
                  <Field label="Phone">
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><Phone className="h-4 w-4" /></span>
                      <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" type="tel" inputMode="tel" className="pl-10" autoComplete="tel" required />
                    </div>
                  </Field>
                </div>

                <Field label="Work email" hint={usingGoogle ? 'Verified by Google for this signup.' : undefined}>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><Mail className="h-4 w-4" /></span>
                    <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@restaurant.com" type="email" className="pl-10" autoComplete="email" required readOnly={usingGoogle} aria-readonly={usingGoogle || undefined} />
                  </div>
                </Field>

                {!usingGoogle && (
                  <Field label="Password">
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><Lock className="h-4 w-4" /></span>
                      <Input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Create a strong password" className="pl-10 pr-10" autoComplete="new-password" required />
                      <button type="button" onClick={() => setShowPassword((v) => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-200" aria-label={showPassword ? 'Hide password' : 'Show password'}>
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                      {passwordChecks.map((check) => (
                        <span key={check.label} className={`flex items-center gap-1.5 text-[11px] font-medium ${check.ok ? 'text-mint-300' : 'text-white/40'}`}>
                          <span className={`grid h-3.5 w-3.5 place-items-center rounded-full border ${check.ok ? 'border-mint-400 bg-mint-400 text-ink-900' : 'border-white/25'}`}>{check.ok && <CheckCircle2 className="h-2.5 w-2.5" />}</span>
                          {check.label}
                        </span>
                      ))}
                    </div>
                  </Field>
                )}

                <Field label="GSTIN (optional)" hint="You can add or update this later in Settings → Restaurant profile.">
                  <Input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="e.g. 27ABCDE1234F1Z5" maxLength={15} />
                </Field>

                {error && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200" role="alert">{error}</div>}

                <Button type="submit" full loading={loading} size="lg" icon={<ArrowRight className="h-4 w-4" />}>{usingGoogle ? 'Create my workspace with Google' : 'Create my restaurant workspace'}</Button>
                <p className="text-center text-[11px] text-white/40">By continuing you agree to use RestroOS responsibly and keep your account credentials secure.</p>
              </form>
            </Card>

            <p className="mt-6 text-center text-sm text-white/50">
              Already have an account? <Link to="/login" className="inline-flex items-center gap-1 font-semibold text-ember-400 hover:text-ember-300"><ArrowLeft className="h-3.5 w-3.5" />Sign in</Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
