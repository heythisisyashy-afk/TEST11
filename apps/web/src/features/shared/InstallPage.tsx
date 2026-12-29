import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft, CheckCircle2, Chrome, Download, HardDriveDownload, RefreshCw,
  Compass, ShieldCheck, Smartphone, WifiOff, type LucideIcon,
} from 'lucide-react';
import { Button, Card, Tabs, useToast } from '../../components/ui';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type Platform = 'chrome' | 'edge' | 'safari' | 'android' | 'ios';

const platforms: { id: Platform; label: string; icon: LucideIcon; steps: string[] }[] = [
  {
    id: 'chrome',
    label: 'Chrome',
    icon: Chrome,
    steps: [
      'Open RestroOS in Chrome on your laptop or desktop.',
      'Click the install icon in the address bar (a monitor with a download arrow).',
      'Choose Install. The app opens in its own window and appears in your launcher.',
      'If you do not see the icon, open the three-dot menu and select “Cast, save and share → Install page as app”.',
    ],
  },
  {
    id: 'edge',
    label: 'Edge',
    icon: HardDriveDownload,
    steps: [
      'Open RestroOS in Microsoft Edge.',
      'Select the three-dot menu, then “Apps”.',
      'Choose “Install this site as an app” and confirm.',
      'Pin the new app to your taskbar or Start menu for one-click access.',
    ],
  },
  {
    id: 'safari',
    label: 'Compass',
    icon: Compass,
    steps: [
      'Open RestroOS in Compass on macOS.',
      'Choose File → Add to Dock (macOS 14 or newer).',
      'On older macOS versions, use the Share button → Add to Home Screen.',
      'Confirm the name and the app opens without the browser toolbar.',
    ],
  },
  {
    id: 'android',
    label: 'Android',
    icon: Smartphone,
    steps: [
      'Open the menu link in Chrome on your Android phone or tablet.',
      'Tap the three-dot menu and choose “Install app” or “Add to Home screen”.',
      'Confirm the prompt — the RestroOS icon appears in your app drawer.',
      'For kiosk tablets, pin the app and enable fullscreen from the kiosk screen.',
    ],
  },
  {
    id: 'ios',
    label: 'iOS',
    icon: Smartphone,
    steps: [
      'Open the menu link in Compass on iPhone or iPad. Chrome cannot install apps on iOS.',
      'Tap the Share button (square with an arrow).',
      'Scroll down and select “Add to Home Screen”.',
      'Rename if you like, tap Add, then open the new home-screen icon.',
    ],
  },
];

export default function InstallPage() {
  const { toast } = useToast();
  const [active, setActive] = useState<Platform>('chrome');
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => { setInstalled(true); setDeferred(null); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const current = platforms.find((p) => p.id === active) ?? platforms[0];
  const CurrentIcon = current.icon;

  const installNow = async () => {
    if (!deferred) {
      toast('Use the browser menu', 'Your browser will show the install option in its address bar or menu.', 'info');
      return;
    }
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === 'accepted') toast('Installing RestroOS', 'The app will appear in your launcher shortly.');
    setDeferred(null);
  };

  return (
    <div className="min-h-screen bg-ink-50 dark:bg-ink-950">
      <header className="border-b border-ink-200/70 bg-white dark:border-ink-800 dark:bg-ink-900">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2 font-display text-lg font-extrabold text-ink-900 dark:text-white">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-ember-500 text-white">R</span>
            Restro<span className="text-ember-500">OS</span>
          </Link>
          <Link to="/"><Button variant="ghost" size="sm" icon={<ArrowLeft className="h-4 w-4" />}>Back to home</Button></Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full bg-ember-100 px-3 py-1 text-xs font-bold uppercase tracking-wide text-ember-700 dark:bg-ember-900/40 dark:text-ember-300"><Download className="h-3.5 w-3.5" /> PWA install guide</span>
            <h1 className="mt-4 font-display text-4xl font-extrabold tracking-tight text-ink-900 dark:text-white">Install RestroOS anywhere.</h1>
            <p className="mt-3 max-w-2xl text-ink-500 dark:text-ink-400">Run the QR menu, kiosk and staff tools like native apps — no app store, no updates to manage by hand.</p>
          </div>
          <Button size="lg" onClick={() => void installNow()} disabled={installed} icon={installed ? <CheckCircle2 className="h-5 w-5" /> : <Download className="h-5 w-5" />}>
            {installed ? 'Installed' : deferred ? 'Install app' : 'Check browser support'}
          </Button>
        </div>

        <Card className="mt-10 p-0">
          <div className="border-b border-ink-100 px-4 pt-4 dark:border-ink-800">
            <Tabs
              tabs={platforms.map((p) => ({ id: p.id, label: p.label }))}
              active={active}
              onChange={(id) => setActive(id as Platform)}
            />
          </div>
          <div className="p-5 sm:p-7">
            <div className="flex items-center gap-3">
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><CurrentIcon className="h-6 w-6" /></span>
              <div>
                <h2 className="font-display text-xl font-bold text-ink-900 dark:text-white">Install on {current.label}</h2>
                <p className="text-sm text-ink-500">Follow these steps once on each device.</p>
              </div>
            </div>
            <ol className="mt-6 space-y-4">
              {current.steps.map((step, index) => (
                <li key={step} className="flex gap-4">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink-900 text-sm font-bold text-white dark:bg-ember-500">{index + 1}</span>
                  <p className="pt-1 text-sm leading-relaxed text-ink-700 dark:text-ink-200">{step}</p>
                </li>
              ))}
            </ol>
          </div>
        </Card>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <Card>
            <div className="flex items-center gap-2 text-ink-900 dark:text-white"><WifiOff className="h-5 w-5 text-ember-500" /><h3 className="font-display text-lg font-bold">Works between connections</h3></div>
            <p className="mt-2 text-sm leading-relaxed text-ink-500 dark:text-ink-400">The app shell, menu you have already viewed and your open cart are cached on device. Orders and live statuses sync as soon as the connection returns.</p>
            <ul className="mt-4 space-y-2 text-sm text-ink-600 dark:text-ink-300">
              <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 text-mint-600" /> Cart contents survive a brief network drop.</li>
              <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 text-mint-600" /> Live order status reconnects automatically.</li>
              <li className="flex gap-2"><RefreshCw className="mt-0.5 h-4 w-4 text-sky-600" /> Pull to refresh re-fetches the latest menu and availability.</li>
            </ul>
          </Card>
          <Card>
            <div className="flex items-center gap-2 text-ink-900 dark:text-white"><ShieldCheck className="h-5 w-5 text-ember-500" /><h3 className="font-display text-lg font-bold">Safe on shared devices</h3></div>
            <p className="mt-2 text-sm leading-relaxed text-ink-500 dark:text-ink-400">Staff sessions use expiring access tokens and branch-scoped permissions. Customer orders are tied to the signed QR token on the table.</p>
            <p className="mt-4 text-sm text-ink-500">Need a staff account? Ask your owner or manager to add you under Settings → Staff, then sign in from the installed app.</p>
            <Link to="/login" className="mt-4 inline-block"><Button variant="outline">Go to login</Button></Link>
          </Card>
        </div>
      </main>
    </div>
  );
}
