/**
 * One press of «اعمل نسخة» means one copy.
 *
 * The defect this replaces: with no number saved yet, the press only opened the number field and returned, so the press
 * that looked like a copy left nothing behind — and the next Restore answered «مفيش نسخة احتياطية على الجهاز ترجع لها».
 * The number is asked for once, saved, and the same press carries straight on into the copy.
 *
 * Kept out of the component so the rule can be proved without a phone.
 */
export interface TakePorts {
  /** the number already in the device keystore, or null */
  storedPin: () => Promise<string | null>;
  /** asks him for the four digits; resolves with them, or null if he backs out */
  askPin: () => Promise<string | null>;
  savePin: (pin: string) => Promise<void>;
  create: (pin: string) => Promise<{ name: string }>;
  /** the copy he can reach: the system Save-to-Files picker. A cancel is not a failure of the copy. */
  saveOut: (created: { name: string }) => Promise<boolean>;
}

export type TakeOutcome =
  | { made: true; name: string; saved: boolean }
  | { made: false; reason: 'cancelled' | 'failed'; error?: Error };

export async function takeOnce(p: TakePorts): Promise<TakeOutcome> {
  let pin = await p.storedPin().catch(() => null);
  if (!pin) {
    const asked = await p.askPin();
    if (!asked) return { made: false, reason: 'cancelled' };
    try { await p.savePin(asked); }
    catch (error) { return { made: false, reason: 'failed', error: error as Error }; }
    pin = asked;
  }
  let created: { name: string };
  try { created = await p.create(pin); }
  catch (error) { return { made: false, reason: 'failed', error: error as Error }; }
  let saved = false;
  try { saved = await p.saveOut(created); } catch { saved = false; }
  return { made: true, name: created.name, saved };
}
