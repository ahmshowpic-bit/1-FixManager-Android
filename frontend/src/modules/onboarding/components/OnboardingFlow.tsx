import appIcon from '@/assets/app-icon.png';
import {
  AlertTriangle, ArrowLeft, Bell, Camera, CloudUpload, FileText, Globe, Lock, MessageCircle,
  Package, PackageCheck, Share2, ShieldCheck, TrendingUp, Truck, UserCog, Users, Wallet, WifiOff, Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { LicenseCard } from '@/modules/license/components/LicenseCard';
import { useLicense } from '@/modules/license/hooks/useLicense';
import { cn } from '@/lib/cn';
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
    title: 'أهلاً بيك في فيكس مانجر',
    subtitle: 'كل شغل المحل في مكان واحد، من استلام الجهاز لحد تسليمه للعميل.',
    cta: 'يلا نبدأ',
    chips: [
      { icon: WifiOff, label: 'يشتغل بدون إنترنت', tone: 'primary' },
      { icon: ShieldCheck, label: 'بياناتك مشفّرة على جهازك', tone: 'primary' },
      { icon: Globe, label: 'عربي بالكامل', tone: 'primary' },
    ],
  },
  {
    key: 'workflow',
    title: 'من الاستلام للتسليم',
    subtitle: 'كل جهاز له أمر شغل بحالته، وصوره محفوظة من أول لحظة.',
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
    title: 'بلّغ عميلك على واتساب',
    subtitle: 'رسالة واتساب جاهزة أول ما الجهاز يخلص، تذكير بالمتبقي، وتقارير PDF تتشارك في ثانية.',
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
    title: 'قطعتك وفلوسك تحت عينك',
    subtitle: 'المخزون بيتخصم لوحده، والنواقص بتوصل للمورد، والدرج والأرباح محسوبين.',
    cta: 'التالي',
    cards: [
      { icon: Package, label: 'المخزون', tone: 'primary' },
      { icon: AlertTriangle, label: 'تنبيه النواقص', tone: 'warning' },
      { icon: Truck, label: 'الموردين', tone: 'info' },
      { icon: Wallet, label: 'الدرج', tone: 'success' },
      { icon: TrendingUp, label: 'الأرباح', tone: 'primary' },
      { icon: Users, label: 'مديونيات العملاء', tone: 'danger' },
    ],
  },
  {
    key: 'safety',
    title: 'بياناتك في أمان',
    subtitle: 'نسخة احتياطية على جهازك أو Google Drive، وقفل برمز، ووضع للمدير ووضع للفني.',
    cta: 'التالي',
    cards: [
      { icon: CloudUpload, label: 'نسخة احتياطية', tone: 'primary' },
      { icon: Lock, label: 'قفل بالرمز', tone: 'info' },
      { icon: UserCog, label: 'مدير وفني', tone: 'success' },
      { icon: WifiOff, label: 'بدون إنترنت', tone: 'warning' },
    ],
  },
  {
    key: 'activation',
    title: 'فعّل التطبيق',
    subtitle: 'خطوتان لبدء استخدام برنامجك بأمان',
  },
];

const LAST = PANELS.length - 1;

function Dots({ index }: { index: number }) {
  return (
    <div data-onboarding-dots className="mb-4 flex items-center justify-center gap-2" aria-hidden="true">
      {PANELS.map((p, i) => <span key={p.key} className={cn('h-2 rounded-full transition-all duration-300', i === index ? 'w-8 bg-primary' : 'w-2 bg-primary/20')} />)}
    </div>
  );
}

function Chips({ items }: { items: Feature[] }) {
  return (
    <div className="flex flex-col items-center gap-3">
      {items.map(({ icon: Icon, label }) => (
        <div key={label} data-onboarding-chip className="flex items-center gap-2.5 rounded-full bg-card px-5 py-3 shadow-sm">
          <span className="text-sm font-bold leading-6">{label}</span>
          <Icon size={18} strokeWidth={2.2} className="shrink-0 text-primary" aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}

function Cards({ items }: { items: Feature[] }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {items.map(({ icon: Icon, label, tone, step }) => (
        <div key={label} data-onboarding-card className="onboarding-card relative rounded-3xl bg-card px-3 pb-5 pt-6 text-center">
          {step && <span className="absolute end-3 top-3 grid h-6 w-6 place-items-center rounded-full bg-surface text-[12px] font-bold text-muted">{step}</span>}
          <span className={cn('mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl', TONE[tone])} aria-hidden="true"><Icon size={26} strokeWidth={2} /></span>
          <p className="text-[15px] font-bold leading-6">{label}</p>
        </div>
      ))}
    </div>
  );
}

/**
 * First-launch intro, shown in place of the activation screen while the device is not activated yet.
 * The last panel IS the real activation step (the existing LicenseCard), so its own button is the final CTA.
 */
export function OnboardingFlow() {
  const [seen] = useState(onboardingSeen);
  const [index, setIndex] = useState(0);
  const license = useLicense();
  const panel = PANELS[index] ?? PANELS[0]!;

  // An activated device never sees the intro again, even if storage was cleared.
  useEffect(() => { if (license.data?.state === 'active') markOnboardingSeen(); }, [license.data?.state]);
  // Reaching the activation step counts as having seen the intro: a relaunch goes straight to the activation card.
  useEffect(() => { if (index === LAST) markOnboardingSeen(); }, [index]);

  if (seen) return <main className="h-full overflow-y-auto bg-background px-3 py-5"><div className="mx-auto w-full max-w-md"><LicenseCard standalone /></div></main>;

  return (
    <main data-onboarding data-onboarding-panel={panel.key} className="flex h-full flex-col overflow-hidden bg-background" aria-label="جولة تعريفية">
      <header className={cn('onboarding-hero relative shrink-0 rounded-b-[2.25rem] px-6 text-center text-white',
        index === 0 ? 'pb-8 pt-[calc(env(safe-area-inset-top)+30px)]' : index === LAST ? 'pb-4 pt-[calc(env(safe-area-inset-top)+8px)]' : 'pb-7 pt-[calc(env(safe-area-inset-top)+22px)]')}>
        {index !== 0 && (
          <div className={cn('onboarding-mark mx-auto mb-4', index === LAST && 'onboarding-mark-sm')} aria-hidden="true">
            <img src={appIcon} alt="" className={index === LAST ? 'h-9 w-9 rounded-lg' : 'h-11 w-11 rounded-xl'} />
          </div>
        )}
        <h1 className={cn('font-extrabold leading-9', index === LAST ? 'text-[23px]' : 'text-[26px]')}>{panel.title}</h1>
        <p className={cn('mx-auto mt-2 max-w-[20rem] leading-7 text-white/85', index === LAST ? 'text-[13px]' : 'text-[13.5px]')}>{panel.subtitle}</p>
      </header>

      <div key={panel.key} className={cn('onboarding-body min-h-0 flex-1 overflow-y-auto px-4 pb-3', panel.key === 'activation' ? 'pt-4' : 'pt-5', panel.key === 'welcome' && 'flex flex-col')}>
        {panel.key === 'welcome' ? (
          // auto margins centre the art and the chips when there is room and never clip the top when there is not
          <div className="my-auto">
            <div className="onboarding-art mb-8 grid place-items-center" aria-hidden="true">
              <img src={appIcon} alt="" className="h-28 w-28 rounded-[1.9rem]" />
            </div>
            <Chips items={panel.chips ?? []} />
          </div>
        ) : panel.chips && <Chips items={panel.chips} />}
        {panel.cards && <Cards items={panel.cards} />}
        {panel.key === 'activation' && (
          <div data-onboarding-activation className="mx-auto w-full max-w-md"><LicenseCard standalone embedded /></div>
        )}
        <span className="sr-only" role="status">الخطوة {index + 1} من {PANELS.length}</span>
        {!panel.cta && <div className="pt-4 pb-[calc(env(safe-area-inset-bottom)+6px)]"><Dots index={index} /></div>}
      </div>

      {panel.cta && (
        <footer className="relative shrink-0 bg-background px-4 pb-[calc(env(safe-area-inset-bottom)+14px)] pt-2">
          <Dots index={index} />
          <button type="button" data-onboarding-cta onClick={() => setIndex((i) => Math.min(i + 1, LAST))}
            className="onboarding-cta flex h-14 w-full items-center justify-center gap-2 rounded-full text-lg font-extrabold text-white">
            <span>{panel.cta}</span><ArrowLeft size={22} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </footer>
      )}
    </main>
  );
}
