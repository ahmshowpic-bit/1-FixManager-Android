import { useEffect, useState } from 'react';

interface SafetyCopyInfo { name: string; size: number; createdAt: string }
/** What the bridge answers: the copies that proved themselves, how many bad ones were removed, whether it could check. */
interface SafetyDoorState { copies: SafetyCopyInfo[]; hidden: number; checked: boolean }
/** Handed over by the bridge on the window; absent in a browser build, which never shows this screen. */
interface SafetyDoor { state(): Promise<SafetyDoorState>; restore(name: string): Promise<{ bytes: number }> }
const door = (): SafetyDoor | null => (window as unknown as { shopSafetyDoor?: SafetyDoor }).shopSafetyDoor ?? null;

/**
 * The door out of a startup that cannot read the database.
 *
 * When the settings read never comes back, the shell is unreachable — and with it Settings, and with it every restore
 * screen the app has. The owner is left on a screen whose only action is «إعادة المحاولة», retrying into the same wall,
 * with a shop's data he cannot reach. The machinery to get him out was already on the phone: the app writes a safety copy
 * of the database (VACUUM INTO, same key) before every migration, and a native plugin can swap one back in. This is only
 * the door to it.
 *
 * Three rules, because this touches the only copy of his data he can reach:
 *   - nothing happens without his tap; the first thing shown is a list, not an action;
 *   - before anything is replaced he is told, in plain words, what the tap does and that the current file is kept;
 *   - if there is no safety copy on the device, it says so — an empty list is information, not a failure to hide.
 *
 * It talks to the device directly and not through the local API: the API is exactly what is stuck.
 */
export function SafetyCopyDoor(): React.ReactElement {
  const [doorState, setDoorState] = useState<SafetyDoorState | null>(null);
  const copies = doorState?.copies ?? null;
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<SafetyCopyInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || doorState !== null) return;
    let alive = true;
    const d = door();
    if (!d) { setDoorState({ copies: [], hidden: 0, checked: true }); return; }
    void d.state()
      .then((r) => { if (alive) setDoorState(r); })
      .catch(() => { if (alive) setDoorState({ copies: [], hidden: 0, checked: false }); });
    return () => { alive = false; };
  }, [open, doorState]);

  const when = (iso: string): string => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const two = (n: number): string => String(n).padStart(2, '0');
    return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
  };
  const mb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} م.ب`;

  const doRestore = async (): Promise<void> => {
    const d = door();
    if (!chosen || !d) return;
    setBusy(true); setError(null);
    try {
      await d.restore(chosen.name);
      // the connection has been swapped and reopened: a reload is what makes the app read the restored database
      window.location.reload();
    } catch (e) {
      setBusy(false);
      setError(String((e as Error)?.message ?? e).slice(0, 200));
    }
  };

  if (!open) {
    return (
      <button type="button" className="mt-2 text-xs font-bold text-muted underline" onClick={() => setOpen(true)}>
        استعادة نسخة أمان قديمة…
      </button>
    );
  }

  return (
    <div className="mt-4 w-full max-w-sm rounded-xl border border-border bg-background/60 p-3 text-start">
      <p className="text-xs font-bold">نسخ الأمان الموجودة على هذا الجهاز</p>
      <p className="mt-1 text-[11px] leading-5 text-muted">
        التطبيق بيحفظ نسخة من البيانات قبل كل تحديث. لو البيانات الحالية مش بتفتح، ممكن ترجع لنسخة منها.
      </p>

      {copies === null && <p className="mt-2 text-[11px] text-muted">جارٍ القراءة…</p>}

      {doorState !== null && !doorState.checked && (
        <p className="mt-2 text-[11px] leading-5 text-warning">
          مش قادرين نفتح قاعدة البيانات دلوقتي عشان نتأكد من النسخ. محصلش أي تغيير، ومحاولناش نرجّع حاجة من غير ما
          نتأكد منها.
        </p>
      )}

      {copies !== null && doorState?.checked && copies.length === 0 && (
        <p className="mt-2 text-[11px] leading-5 text-warning">
          مفيش نسخة أمان سليمة على الجهاز ده. يعني مفيش نسخة محفوظة قبل التحديث نرجع لها من هنا — البيانات الحالية زي
          ما هي، ومحصلش أي تغيير.
        </p>
      )}

      {copies !== null && copies.length > 0 && (
        <p className="mt-2 text-[11px] leading-5 text-muted">
          النسخ دي اتفتحت بالشفرة بتاعة الجهاز واتفحصت، وسليمة — تقدر ترجع لأي واحدة منها.
        </p>
      )}

      {(doorState?.hidden ?? 0) > 0 && (
        <p className="mt-2 text-[11px] leading-5 text-muted">
          وفي {doorState?.hidden} نسخة قديمة اتفحصت وطلع فيها خلل (ناقصة أو مش مكتملة)، فاتشالت ومش معروضة هنا — مكنش
          ينفع نرجع منها أصلاً.
        </p>
      )}

      {copies !== null && copies.length > 0 && (
        <ul className="mt-2 space-y-1">
          {copies.map((c) => (
            <li key={c.name}>
              <button
                type="button"
                disabled={busy}
                onClick={() => { setChosen(c); setError(null); }}
                className={`w-full rounded-lg border px-2 py-2 text-[11px] ${chosen?.name === c.name ? 'border-primary font-bold' : 'border-border'}`}
              >
                {when(c.createdAt)} · {mb(c.size)}
              </button>
            </li>
          ))}
        </ul>
      )}

      {chosen && (
        <div className="mt-3 rounded-lg border border-warning/40 bg-warning/5 p-2">
          <p className="text-[11px] leading-5">
            هيتم استبدال البيانات الحالية بالنسخة اللي من {when(chosen.createdAt)}. البيانات الحالية مش هتتمسح: هتتحفظ على
            الجهاز باسم <span dir="ltr">.before-restore</span>. بعدها التطبيق هيعيد فتح نفسه.
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={busy} onClick={() => void doRestore()} className="rounded-lg bg-primary px-3 py-2 text-[11px] font-bold text-white">
              {busy ? 'جارٍ الاسترجاع…' : 'استرجع النسخة دي'}
            </button>
            <button type="button" disabled={busy} onClick={() => setChosen(null)} className="rounded-lg border border-border px-3 py-2 text-[11px]">
              إلغاء
            </button>
          </div>
        </div>
      )}

      {error && <p className="mt-2 text-[11px] leading-5 text-danger">ماحصلش الاسترجاع: {error}</p>}

      <button type="button" className="mt-3 text-[11px] text-muted underline" onClick={() => { setOpen(false); setChosen(null); }}>
        رجوع
      </button>
    </div>
  );
}
