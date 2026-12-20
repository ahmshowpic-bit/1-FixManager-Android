import { useState } from 'react';
import { WizardShell, type WizardStep } from '@/components/WizardShell';
import { Input } from '@/components/ui/input';

export interface PartyBody { name: string; phone: string | null; notes: string | null }

/**
 * New customer / new supplier as three one-field steps (name, phone, notes), same shell as the receive wizards.
 * Enter = next field/step; Enter in the notes step saves, so notes are one line. Editing stays a single form.
 */
export function PartyWizard({ title, nameLabel, nameHeading, requiredNote, pending, onClose, onSave }: {
  title: string; nameLabel: string; nameHeading: string; requiredNote: string; pending: boolean; onClose: () => void; onSave: (b: PartyBody) => void;
}) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const steps: WizardStep[] = [
    {
      id: 'name', label: nameLabel, heading: nameHeading, canNext: name.trim().length > 0, blockedNote: requiredNote,
      body: <Input id="pw-name" aria-label={nameLabel} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: 'phone', label: 'رقم الهاتف', heading: 'رقم الهاتف؟', hint: 'اختياري. إذا لم يوجد رقم، اضغط تخطي.',
      skip: { label: 'تخطّي', run: () => setPhone('') },
      body: <Input id="pw-phone" aria-label="رقم الهاتف" dir="ltr" className="text-right" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />,
    },
    {
      id: 'notes', label: 'ملاحظات', heading: 'ملاحظات؟', hint: 'اختياري. زر Enter في الكيبورد بيحفظ.', enterHint: 'done', finishLabel: 'حفظ',
      body: <Input id="pw-notes" aria-label="ملاحظات" autoComplete="off" value={notes} onChange={(e) => setNotes(e.target.value)} />,
    },
  ];
  const finish = () => onSave({ name: name.trim(), phone: phone.trim() || null, notes: notes.trim() || null });
  return <WizardShell open onClose={onClose} title={title} steps={steps} step={step} onStepChange={setStep} onFinish={finish} pending={pending} />;
}
