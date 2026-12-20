import appIcon from '@/assets/app-icon.png';
import {
  AlertTriangle, ArrowLeft, Bell, Camera, CloudUpload, FileText, Globe, Lock, MessageCircle, RefreshCw,
  Package, PackageCheck, Share2, ShieldCheck, TrendingUp, Truck, Users, Wallet, WifiOff, Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LicenseCard } from '@/modules/license/components/LicenseCard';
import { SignInCard } from '@/modules/settings/components/SignInCard';
import { useLicense } from '@/modules/license/hooks/useLicense';
import { cn } from '@/lib/cn';
import { TONE_INTRO, TONE_LIGHT, useStatusBarTone } from '@/lib/statusBarTone';
import { markOnboardingSeen, onboardingSeen } from '../lib/onboardingPref';
import './onboarding.css';

type Tone = 'primary' | 'info' | 'success' | 'warning' | 'danger';
const TONE: Record<Tone, string> = {
  primary: 'bg-primary-soft text-primary',
  info: 'bg-info-soft text-info',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
};

interface Feature { icon: LucideIcon; label: string; tone: Tone; step?: string }
interface Panel { key: string; title: string; subtitle: string; cta?: string; chips?: Feature[]; cards?: Feature[] }

/** Text and icon order follow the approved mockups: numbered cards on the workflow panel, plain icon cards on the rest. */
const PANELS: Panel[] = [
  {
    key: 'welcome',
    title: 'مرحبًا بك في FixManager',
    subtitle: 'كل أعمال المحل في مكان واحد، من استلام الجهاز حتى تسليمه إلى العميل.',
    cta: 'ابدأ الآن',
    chips: [
      { icon: WifiOff, label: 'يعمل دون إنترنت', tone: 'primary' },
      { icon: ShieldCheck, label: 'بياناتك مشفّرة على جهازك', tone: 'primary' },
      { icon: Globe, label: 'عربي بالكامل', tone: 'primary' },
    ],
  },
  {
    key: 'workflow',
    title: 'من الاستلام إلى التسليم',
    subtitle: 'لكل جهاز أمر عمل بحالته، وصوره محفوظة منذ لحظة الاستلام.',
    cta: 'التالي',
    cards: [
      { icon: Camera, label: 'استلام بالصور', tone: 'primary', step: '١' },
      { icon: Wrench, label: 'تحت الصيانة', tone: 'info', step: '٢' },
      { icon: PackageCheck, label: 'جاهز للتسليم', tone: 'success', step: '٣' },
      { icon: Truck, label: 'تسليم وتحصيل', tone: 'warning', step: '٤' },
    ],
  },
  {
    key: 'whatsapp',
    title: 'إبلاغ عميلك عبر واتساب',
    subtitle: 'رسالة واتساب جاهزة عند اكتمال الجهاز، وتذكير بالمبلغ المتبقي، وتقارير PDF قابلة للمشاركة فورًا.',
    cta: 'التالي',
    cards: [
      { icon: MessageCircle, label: 'إبلاغ واتساب', tone: 'success' },
      { icon: Bell, label: 'تذكير بالمتبقي', tone: 'warning' },
      { icon: Share2, label: 'مشاركة سريعة', tone: 'primary' },
      { icon: FileText, label: 'تقرير PDF', tone: 'danger' },
    ],
  },
  {
    key: 'stock',
    title: 'قطعك وأموالك تحت متابعتك',
    subtitle: 'يُخصم المخزون تلقائيًا، وتصل النواقص إلى المورد، ويُحسب الدرج والأرباح بدقة.',
    cta: 'التالي',
    cards: [
      { icon: Package, label: 'المخزون', tone: 'primary' },
      { icon: AlertTriangle, label: 'تنبيه النواقص', tone: 'warning' },
      { icon: Truck, label: 'الموردون', tone: 'info' },
      { icon: Wallet, label: 'الدرج', tone: 'success' },
      { icon: TrendingUp, label: 'الأرباح', tone: 'primary' },
      { icon: Users, label: 'مديونيات العملاء', tone: 'danger' },
    ],
  },
  {
    key: 'safety',
    title: 'بياناتك في أمان',
    subtitle: 'نسخة احتياطية على جهازك أو في Google Drive، ومزامنة مع الكمبيوتر، وقفل برمز.',
    cta: 'التالي',
    cards: [
      { icon: CloudUpload, label: 'نسخة احتياطية', tone: 'primary' },
      // what it does for him, not how: the same repairs, the same answers, on whichever device is in his hand
      { icon: RefreshCw, label: 'مزامنة مع الكمبيوتر', tone: 'success' },
      { icon: Lock, label: 'قفل بالرمز', tone: 'info' },
      { icon: WifiOff, label: 'بدون إنترنت', tone: 'warning' },
    ],
  },
  {
    key: 'activation',
    title: 'فعّل التطبيق',
    subtitle: 'خطوتان لبدء استخدام التطبيق بأمان.',
  },
];

const LAST = PANELS.length - 1;

function Dots({ index }: { index: number }) {
  return (
    <div data-onboarding-dots className="ob-dots" aria-hidden="true">
      {PANELS.map((p, i) => <span key={p.key} className="ob-dot" data-on={i === index ? '' : undefined} />)}
    </div>
  );
}

function Chips({ items }: { items: Feature[] }) {
  return (
    <div className="ob-chips">
      {items.map(({ icon: Icon, label }) => (
        <div key={label} data-onboarding-chip className="ob-chip">
          <span>{label}</span>
          <Icon size={17} strokeWidth={2.2} aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}

function Cards({ items }: { items: Feature[] }) {
  return (
    <div className="ob-cards">
      {items.map(({ icon: Icon, label, tone, step }, i) => (
        <div
          key={label}
          data-onboarding-card
          className={cn('ob-card', items.length % 2 === 1 && i === items.length - 1 && 'ob-card-wide')}
        >
          {step && <span className="ob-step">{step}</span>}
          <span className={cn('ob-tile', TONE[tone])} aria-hidden="true"><Icon strokeWidth={2} /></span>
          <p className="ob-label">{label}</p>
        </div>
      ))}
    </div>
  );
}

/** Keeps the reused activation card inside the panel: scales it down (never below 0.45) when the phone is short
 *  or the text setting is large, so its button and the dots stay on screen with no scrolling. */
function useFitZoom(ref: React.RefObject<HTMLDivElement | null>, key: string) {
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const fit = () => {
      const avail = parent.clientHeight - 26;   // leave a small cushion so the card never nudges the panel
      if (avail <= 0) return;
      // zoom changes the card's layout width, so text rewraps: measure what is actually rendered and iterate.
      const applied = el.style.zoom;
      let z = 1;
      for (let i = 0; i < 5; i++) {
        el.style.zoom = String(z);
        const h = el.getBoundingClientRect().height;
        if (h <= avail || z <= 0.451) break;
        z = Math.max(0.45, z * (avail / h) * 0.995);
      }
      el.style.zoom = applied;   // leave React's applied value in place, so a no-op fit cannot strip it
      setZoom((prev) => (Math.abs(prev - z) > 0.005 ? z : prev));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    ro.observe(el);          // the card grows when the device code arrives
    return () => ro.disconnect();
  }, [ref, key]);
  return zoom;
}

/**
 * First-launch intro, shown in place of the activation screen while the device is not activated yet.
 * The last panel IS the real activation step (the existing LicenseCard), so its own button is the final CTA.
 * Every panel is sized to fit the phone without scrolling: dots and the pill CTA are always on screen.
 */
export function OnboardingFlow() {
  const [seen] = useState(onboardingSeen);
  const [index, setIndex] = useState(0);
  const license = useLicense();
  const cardRef = useRef<HTMLDivElement>(null);
  const panel = PANELS[index] ?? PANELS[0]!;
  const zoom = useFitZoom(cardRef, `${panel.key}:${license.data ? 'ready' : 'loading'}`);
  /** His order: the link comes AFTER activation, and only once it has gone through. Nothing Google-related before it. */
  const activated = license.data?.state === 'active';
  // The intro header is what sits at the top of the screen, so the status bar strip takes its indigo and white icons.
  // The plain activation card (returning device) is a light page and takes the light surface with dark icons.
  useStatusBarTone('onboarding', seen ? TONE_LIGHT : TONE_INTRO);

  // An activated device never sees the intro again, even if storage was cleared.
  useEffect(() => { if (license.data?.state === 'active') markOnboardingSeen(); }, [license.data?.state]);
  // Reaching the activation step counts as having seen the intro: a relaunch goes straight to the activation card.
  useEffect(() => { if (index === LAST) markOnboardingSeen(); }, [index]);

  if (seen) return (
    <main className="h-full overflow-y-auto bg-background px-3 py-5">
      <div className="mx-auto w-full max-w-md space-y-3">
        <LicenseCard standalone />
        {activated ? <SignInCard /> : null}
      </div>
    </main>
  );

  return (
    <main data-onboarding data-onboarding-panel={panel.key} className="flex h-full flex-col overflow-hidden bg-background" aria-label="جولة تعريفية">
      <header className={cn('ob-hero shrink-0 rounded-b-[2rem]', panel.key === 'activation' && 'ob-hero-sm')}>
        {panel.key !== 'welcome' && panel.key !== 'activation' && (
          <div className="ob-mark" aria-hidden="true"><img src={appIcon} alt="" /></div>
        )}
        <h1 className="ob-title">{panel.title}</h1>
        <p className="ob-sub">{panel.subtitle}</p>
      </header>

      <div key={panel.key} className="ob-body">
        {panel.key === 'welcome' ? (
          // auto margins centre the art and the chips when there is room and never clip the top when there is not
          <div className="my-auto">
            <div className="ob-art" aria-hidden="true"><img src={appIcon} alt="" /></div>
            <Chips items={panel.chips ?? []} />
          </div>
        ) : panel.key === 'activation' ? (
          <div ref={cardRef} data-onboarding-activation className="ob-activation" style={zoom < 1 ? { zoom } : undefined}>
            <LicenseCard standalone embedded />
            {/* AFTER activation, and only then: the optional Google link (one consent for identity and Drive, which turns the
                queue on). Before this the card is not on the screen at all — he tried to link on an unactivated device. */}
            {activated ? <div className="mt-3"><SignInCard /></div> : null}
          </div>
        ) : (
          <Cards items={panel.cards ?? []} />
        )}
        <span className="sr-only" role="status">الخطوة {index + 1} من {PANELS.length}</span>
      </div>

      <footer className="ob-foot">
        <Dots index={index} />
        {panel.cta ? (
          <button type="button" data-onboarding-cta onClick={() => setIndex((i) => Math.min(i + 1, LAST))} className="ob-cta">
            <span>{panel.cta}</span><ArrowLeft size={20} strokeWidth={2.4} aria-hidden="true" />
          </button>
        ) : null}
      </footer>
    </main>
  );
}
