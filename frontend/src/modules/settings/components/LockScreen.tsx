import { PhoneFeatures, phoneAvailable } from '@/lib/phoneFeatures';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import type { LoginResult } from '@shared/types/staff';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Delete, Lock, ShieldCheck, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { settingsApi } from '@/api/settings';
import appIcon from '@/assets/app-icon.png';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { MANAGER_ACTOR, type Actor } from '@/modules/auth/role';
import { setKeys } from '../hooks/useSettings';
import { cleanPin, PIN_LENGTH } from '../lib/pinForm';
import { LockBackdrop } from './LockBackdrop';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const PER_ROW = 3;                    // technicians per row of the hierarchy; more wrap to the next row
type Tech = { id: number; name: string };
type Who = 'manager' | Tech;

function PersonNode({ kind, name, on, dim, compact, onClick }: { kind: 'manager' | 'technician'; name: string; on: boolean; dim: boolean; compact: boolean; onClick: () => void }) {
  const manager = kind === 'manager';
  const size = manager ? (compact ? 'h-14 w-14' : 'h-24 w-24') : (compact ? 'h-12 w-12' : 'h-16 w-16');
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={manager ? 'المدير' : `الفني ${name}`}
      className={cn('group flex flex-col items-center outline-none transition-opacity duration-300', dim && 'opacity-40 hover:opacity-80')}>
      <span className={cn('flex items-center justify-center rounded-full transition-all duration-300 group-focus-visible:ring-2 group-focus-visible:ring-white', size,
        manager ? 'bg-linear-to-br from-indigo-400 to-primary text-white shadow-[0_0_0_5px_rgba(99,102,241,0.2),0_0_34px_rgba(99,102,241,0.5)] group-hover:scale-105'
          : 'border-2 border-amber-400/60 bg-slate-800 text-amber-300 shadow-lg group-hover:scale-105 group-hover:border-amber-300',
        on && !manager && 'border-amber-300 bg-amber-400/20 shadow-[0_0_0_4px_rgba(251,191,36,0.2),0_0_26px_rgba(251,191,36,0.45)]')}>
        {manager ? <ShieldCheck size={compact ? 22 : 36} /> : <UserRound size={compact ? 20 : 26} />}
      </span>
      <span dir="auto" className={cn('mt-2 max-w-24 truncate font-bold', compact ? 'text-xs' : manager ? 'text-base' : 'text-sm', on && !manager && 'text-amber-200')}>{name}</span>
      {!compact && <span className="text-[10px] text-white/50">{manager ? 'صلاحيات كاملة' : 'فني'}</span>}
    </button>
  );
}

const chunk = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** The hierarchy: the manager on top (fixed), the technicians hanging below him on connector lines. After a choice it shrinks and dims the others. */
function Hierarchy({ technicians, who, onPick }: { technicians: Tech[]; who: Who | null; onPick: (w: Who) => void }) {
  const compact = who !== null;   // and the same rule decides the vertical alignment below, so the two cannot disagree
  const isOn = (w: Who): boolean => who !== null && (w === 'manager' ? who === 'manager' : who !== 'manager' && who.id === w.id);
  return (
    <div className="flex flex-col items-center">
      <PersonNode kind="manager" name="المدير" on={isOn('manager')} dim={compact && !isOn('manager')} compact={compact} onClick={() => onPick('manager')} />
      {chunk(technicians, PER_ROW).map((row, ri) => (
        <div key={ri} className="flex flex-col items-center">
          <span className={cn('w-0.5 bg-linear-to-b from-primary to-amber-400/60', compact ? 'mt-1 h-4' : 'mt-1.5 h-6')} aria-hidden="true" />
          <div className="flex justify-center">
            {row.map((t) => (
              <div key={t.id} className={cn('relative flex flex-col items-center', compact ? 'px-3 pt-4' : 'px-4 pt-7',
                'before:absolute before:inset-x-0 before:top-0 before:border-t-2 before:border-amber-400/40 first:before:start-1/2 last:before:end-1/2 only:before:hidden',
                'after:absolute after:left-1/2 after:top-0 after:-ml-px after:border-l-2 after:border-amber-400/40', compact ? 'after:h-4' : 'after:h-7')}>
                <PersonNode kind="technician" name={t.name} on={isOn(t)} dim={compact && !isOn(t)} compact={compact} onClick={() => onPick(t)} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Full-screen lock. With no technicians registered it is the old screen (manager PIN, plus «دخول كفني» without a PIN).
 * Once technicians exist, the screen shows a hierarchy: the manager on top, the technicians below; everyone taps their own node
 * and types their OWN 4-digit PIN, so the program knows who is working. Before the PIN it shows only counts of ready / late
 * devices (never money), if the manager left that on.
 */
/** The program's brand (not the shop's name): the app icon and the name: the hero of the lock screen, where the clock used to be. */
const BRAND_GRADIENT = { backgroundImage: 'linear-gradient(90deg,#818cf8,#22d3ee)', WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' } as const;
function BrandHero({ compact }: { compact: boolean }) {
  return (
    <div className="flex flex-col items-center text-center" dir="ltr" aria-label="FixManager">
      <img
        src={appIcon} alt="" draggable={false}
        className={cn('select-none drop-shadow-[0_0_16px_rgba(99,102,241,0.6)]', compact ? 'h-12 w-12' : 'h-20 w-20')}
      />
      <span className={cn('font-black leading-none tracking-wide', compact ? 'mt-2 text-3xl' : 'mt-4 text-5xl sm:text-6xl')}>
        <span style={BRAND_GRADIENT}>Fix</span><span className="font-light text-white/90">Manager</span>
      </span>
      {!compact && <span className="mt-3 text-[11px] font-semibold uppercase tracking-[0.4em] text-white/40">Repair · Stock · Profit</span>}
    </div>
  );
}

export function LockScreen({ shopName, onUnlock, allowGuest }: { shopName: string; onUnlock: (actor: Actor, alert: LoginResult['alert']) => void; allowGuest?: boolean }) {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: ['lock', 'people'], queryFn: settingsApi.people, staleTime: 0, refetchOnMount: 'always' });
  const info = useQuery({ queryKey: ['lock', 'info'], queryFn: settingsApi.lockInfo, staleTime: 0, refetchOnMount: 'always', refetchInterval: 30_000 });

  const [biometric,setBiometric]=useState(false);
  useEffect(()=>{if(PERSONAL_ANDROID&&phoneAvailable)void PhoneFeatures.status().then(s=>setBiometric(s.enabled&&s.available)).catch(()=>{});},[]);
  const [picked, setPicked] = useState<Who | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const busyRef = useRef(false);
  const pinRef = useRef('');            // the source of truth while typing fast (state updates lag behind key repeats)

  const technicians = PERSONAL_ANDROID ? [] : people.data?.technicians ?? [];
  const hasTechs = technicians.length > 0;
  const who: Who | null | undefined = picked ?? (people.data ? (hasTechs ? null : 'manager') : people.isError ? 'manager' : undefined);   // undefined = still loading
  const whoRef = useRef<Who | null | undefined>(who);
  useEffect(() => { whoRef.current = who; }, [who]);

  const reset = (): void => { pinRef.current = ''; setPin(''); };

  const submit = useCallback(async (value: string) => {
    const w = whoRef.current;
    if (busyRef.current || !w) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const r = await settingsApi.login(w === 'manager' ? 'manager' : w.id, value);
      onUnlock({ role: r.role, name: r.name, technicianId: r.technicianId }, r.alert);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر التحقق من الرمز');
      pinRef.current = ''; setPin(''); setShake(true); window.setTimeout(() => setShake(false), 450);
    } finally { busyRef.current = false; setBusy(false); }
  }, [onUnlock]);

  const push = useCallback((d: string) => {
    if (busyRef.current || !whoRef.current || pinRef.current.length >= PIN_LENGTH) return;
    const next = pinRef.current + d;
    pinRef.current = next; setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  }, [submit]);
  const back = useCallback(() => {
    if (busyRef.current) return;
    setError(''); pinRef.current = pinRef.current.slice(0, -1); setPin(pinRef.current);
  }, []);

  useEffect(() => {
    if (forgot || !who) return;
    const onKey = (e: KeyboardEvent): void => {
      if (/^[0-9٠-٩۰-۹]$/.test(e.key)) { e.preventDefault(); push(cleanPin(e.key)); }
      else if (e.key === 'Backspace') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [forgot, who, push, back]);

  const recover = async (): Promise<void> => {
    setBusy(true); setError('');
    try {
      await settingsApi.pinRecover(recoveryKey);
      await qc.invalidateQueries({ queryKey: setKeys.settings });       // pinEnabled turns false, the layout opens by itself
      onUnlock(MANAGER_ACTOR, null);
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر الاسترجاع'); }
    finally { setBusy(false); }
  };

  const enterAsGuest = async (): Promise<void> => {
    setBusy(true); setError('');
    try { const r = await settingsApi.guest(); onUnlock({ role: r.role, name: r.name, technicianId: null }, null); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذّر الدخول'); }
    finally { setBusy(false); }
  };

  const choose = (w: Who): void => { reset(); setError(''); setForgot(false); setPicked(w); };
  // The screen tightens as soon as there is no «who are you?» tree to show. While the people list is still loading that is
  // the tight layout too: the first paint must not be a different size than the settled one, or the whole column jumps
  // (it did — 0.09 of layout shift — for every shop with a single manager, which is most of them).
  const compact = who !== null;   // and the same rule decides the vertical alignment below, so the two cannot disagree
  const name = who && who !== 'manager' ? who.name : 'المدير';
  const showTeaser = !!info.data?.teaser && (info.data.ready > 0 || info.data.late > 0);
  const subtitle = forgot ? 'اكتب مفتاح الاسترجاع المحفوظ لإلغاء القفل'
    : who === null ? 'من يستخدم البرنامج الآن؟'
    : who === undefined ? ''
    : hasTechs ? `أهلاً ${name}، أدخل رمزك المكوّن من 4 أرقام` : 'أدخل الرمز المكوّن من 4 أرقام';

  return (
    <div className="relative flex h-full overflow-y-auto bg-sidebar bg-[radial-gradient(120%_70%_at_50%_0%,rgba(99,102,241,0.25),transparent_60%)] bg-no-repeat text-white" role="dialog" aria-label="قفل البرنامج">
      <LockBackdrop />
      <div className={cn('relative z-10 mx-auto flex min-h-full w-full max-w-md flex-col items-center p-4', who !== null && !forgot ? 'justify-start' : 'justify-center', compact ? 'gap-2.5' : 'gap-4')}>
        <BrandHero compact={compact} />
        <div className="mt-1 flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-white"><Lock size={18} /></span>
          <h1 className="text-xl font-extrabold" dir="auto">{shopName}</h1>
        </div>

        {/* The «2 جاهزة للتسليم» line arrives with its own query. Its height is reserved here whether or not it has
            something to say: the column is centred, so a line appearing late re-centred the whole card — the hero jumped
            305px on the frame it landed. One reserved line, always, and nothing below moves. */}
        <div className="flex min-h-6 w-full flex-wrap justify-center gap-2 text-xs font-bold" aria-label="ملخص سريع" aria-live="polite">
          {showTeaser && info.data!.ready > 0 && <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-3 py-1 text-emerald-200"><i className="size-1.5 rounded-full bg-current" />{info.data!.ready} جاهزة للتسليم</span>}
          {showTeaser && info.data!.late > 0 && <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-3 py-1 text-amber-200"><i className="size-1.5 rounded-full bg-current" />{info.data!.late} متأخرة</span>}
        </div>

        <p className="min-h-5 text-sm text-white/70">{subtitle}</p>

        {who !== undefined && <Hierarchy technicians={technicians} who={who} onPick={choose} />}
        {who === null && <p className="text-xs text-white/50">اضغط على اسمك لإدخال الرمز</p>}

        {who && forgot && (
          <div className="w-full max-w-xs space-y-3">
            <Input dir="ltr" className="text-center tracking-widest text-foreground" placeholder="XXXX-XXXX-XXXX-XXXX" aria-label="مفتاح الاسترجاع" autoFocus
              value={recoveryKey} onChange={(e) => setRecoveryKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && recoveryKey.trim()) void recover(); }} />
            <Button className="w-full" disabled={busy || !recoveryKey.trim()} onClick={() => void recover()}>{busy ? 'جارٍ التحقق…' : 'إلغاء القفل'}</Button>
            <button type="button" className="w-full text-sm text-white/70 hover:text-white" onClick={() => { setForgot(false); setError(''); }}>رجوع</button>
          </div>
        )}

        {who && !forgot && (
          <>
            <div className={cn('flex min-h-[22rem] w-full flex-1 flex-col items-center gap-3 rounded-3xl border border-white/10 bg-white/[0.06] p-3 shadow-[0_18px_40px_rgba(0,0,0,0.35)]', shake && 'lock-shake')}>
              <div className="flex gap-4 py-1" aria-hidden="true" dir="ltr">
                {Array.from({ length: PIN_LENGTH }, (_, i) => <span key={i} className={cn('h-3.5 w-3.5 rounded-full border-2 border-white/40 transition-colors', i < pin.length && 'border-indigo-300 bg-indigo-300 shadow-[0_0_10px_rgba(129,140,248,0.9)]')} />)}
              </div>
              <div className="grid w-full flex-1 grid-cols-3 gap-3" style={{ gridTemplateRows: 'repeat(4, minmax(0, 1fr))' }} dir="ltr">
                {KEYS.map((k) => <button key={k} type="button" disabled={busy} onClick={() => push(k)} className="min-h-12 rounded-[22px] border border-white/10 bg-white/10 text-3xl font-bold transition-colors hover:bg-white/20 active:bg-primary/60 disabled:opacity-50">{k}</button>)}
                <span />
                <button type="button" disabled={busy} onClick={() => push('0')} className="min-h-12 rounded-[22px] border border-white/10 bg-white/10 text-3xl font-bold transition-colors hover:bg-white/20 active:bg-primary/60 disabled:opacity-50">0</button>
                <button type="button" aria-label="مسح" disabled={busy} onClick={back} className="flex min-h-12 items-center justify-center rounded-[22px] border border-white/10 bg-white/5 transition-colors hover:bg-white/20 disabled:opacity-50"><Delete size={24} /></button>
              </div>
            </div>
            {PERSONAL_ANDROID && biometric && <Button disabled={busy} onClick={()=>{void PhoneFeatures.unlock().then(async r=>{try{await submit(r.pin);}finally{r.pin='';}}).catch(e=>setError(e instanceof Error?e.message:'استخدم رمز البرنامج'));}}>فتح بالبصمة</Button>}
            {who === 'manager'
              ? <button type="button" className="rounded-full border border-indigo-300/40 bg-indigo-400/10 px-5 py-2 text-sm text-indigo-100 hover:bg-indigo-400/20" onClick={() => { reset(); setForgot(true); setError(''); }}>نسيت الرمز؟</button>
              : <p className="text-xs text-white/50">نسيت رمزك؟ اطلب من المدير تغييره.</p>}
            {!PERSONAL_ANDROID && !hasTechs && allowGuest && (
              <>
                <div className="h-px w-full max-w-xs bg-white/15" />
                <button type="button" disabled={busy} onClick={() => void enterAsGuest()} className="w-full max-w-xs rounded-xl bg-white/10 py-3 text-sm font-bold transition-colors hover:bg-white/20">دخول كفني (بدون رمز)</button>
              </>
            )}
          </>
        )}
        <p role="alert" className="min-h-5 text-center text-sm font-semibold text-red-300">{error}</p>
      </div>
    </div>
  );
}
