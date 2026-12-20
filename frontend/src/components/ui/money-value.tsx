import { cn } from '@/lib/cn';
import { egpParts, type Piastres } from '@/lib/money';

/**
 * A money figure in a card: the amount and «ج.م» on ONE line, the unit smaller, and the amount steps down a size when
 * it gets long, so a five- or six-digit total with decimals can never push the unit onto a line of its own.
 */
export function MoneyValue({ value, big = false, tone, className }: { value: Piastres; big?: boolean; tone?: string; className?: string }) {
  const { amount, unit } = egpParts(value);
  // three steps, so a five- or six-digit total with decimals still fits a 320-wide tile next to its unit
  const tier = amount.length >= 12 ? 'tight' : amount.length >= 9 ? 'long' : 'normal';
  const size = big
    ? { normal: 'text-2xl', long: 'text-xl', tight: 'text-lg' }[tier]
    : { normal: 'text-xl', long: 'text-lg', tight: 'text-base' }[tier];
  const unitSize = tier === 'tight' ? 'text-[10px]' : 'text-xs';
  return (
    <span className={cn('inline-flex max-w-full items-baseline gap-1 whitespace-nowrap', className)}>
      <span className={cn('font-extrabold tabular-nums leading-tight', size, tone)}>{amount}</span>
      <span className={cn('shrink-0 font-bold text-muted', unitSize)}>{unit}</span>
    </span>
  );
}
