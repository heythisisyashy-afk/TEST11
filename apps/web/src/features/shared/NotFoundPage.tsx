import { Link } from 'react-router-dom';
import { ArrowLeft, Compass, Home, LayoutDashboard, QrCode } from 'lucide-react';
import { Button } from '../../components/ui';
import { useAuth } from '../../lib/auth';

export default function NotFoundPage() {
  const { user } = useAuth();
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-ink-950 px-5 py-16 text-white">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(249,115,22,0.28),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(16,185,129,0.14),_transparent_45%)]" />
      <div className="relative w-full max-w-xl text-center">
        <Link to="/" className="inline-flex items-center gap-2.5">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-ember-500 font-display text-lg font-black">R</div>
          <span className="font-display text-xl font-extrabold tracking-tight">RestroOS</span>
        </Link>
        <p className="mt-10 font-display text-[7rem] font-black leading-none tracking-tight text-white/10 sm:text-[9rem]">404</p>
        <div className="-mt-10 sm:-mt-14">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/5 text-ember-300 backdrop-blur"><Compass className="h-7 w-7" /></span>
          <h1 className="mt-5 font-display text-3xl font-extrabold tracking-tight sm:text-4xl">This table doesn’t exist</h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-white/60">
            The page you’re looking for may have been moved, or the link is incomplete. Let’s get you back to something delicious.
          </p>
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
          <Link to="/"><Button size="lg" icon={<Home className="h-4 w-4" />}>Back to homepage</Button></Link>
          {user ? (
            <Link to="/app/dashboard"><Button size="lg" variant="outline" className="border-white/15 bg-white/5 text-white hover:bg-white/10 dark:border-white/15 dark:bg-white/5 dark:text-white dark:hover:bg-white/10" icon={<LayoutDashboard className="h-4 w-4" />}>Open dashboard</Button></Link>
          ) : (
            <Link to="/login"><Button size="lg" variant="outline" className="border-white/15 bg-white/5 text-white hover:bg-white/10 dark:border-white/15 dark:bg-white/5 dark:text-white dark:hover:bg-white/10" icon={<ArrowLeft className="h-4 w-4" />}>Sign in</Button></Link>
          )}
        </div>
        <p className="mt-8 flex items-center justify-center gap-2 text-xs text-white/35"><QrCode className="h-3.5 w-3.5" />At a restaurant? Scan the QR code on your table to open the menu.</p>
      </div>
    </div>
  );
}
