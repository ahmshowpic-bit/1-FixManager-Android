import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { PeriodKind } from '@shared/types/reports';
import { reportsApi } from '@/api/reports';

export const useReport = (period: PeriodKind, from: string | null, to: string | null, enabled = true) =>
  useQuery({
    queryKey: ['reports', period, from, to], queryFn: () => reportsApi.summary(period, from ?? undefined, to ?? undefined),
    enabled: enabled && (period !== 'custom' || (!!from && !!to && to >= from)), placeholderData: keepPreviousData, refetchOnMount: PERSONAL_ANDROID ? true : 'always',
  });

/** Month-by-month figures, the profit forecast and the advice. Always fresh on open; the numbers only move when work is done. */
export const useForecast = (months = 12) => useQuery({ queryKey: ['reports', 'forecast', months], queryFn: () => reportsApi.forecast(months), refetchOnMount: PERSONAL_ANDROID ? true : 'always' });
