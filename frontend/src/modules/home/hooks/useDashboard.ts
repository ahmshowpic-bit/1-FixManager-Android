import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { reportsApi } from '@/api/reports';

/** Always fresh when the page opens (the owner comes back to it after working elsewhere). */
/** `month` = "YYYY-MM" of a past month; none = the current month. */
export const useDashboard = (month?: string) => useQuery({ queryKey: ['dashboard', month ?? 'current'], queryFn: () => reportsApi.dashboard(month), refetchOnMount: PERSONAL_ANDROID ? true : 'always', refetchInterval: 60_000, placeholderData: PERSONAL_ANDROID ? undefined : keepPreviousData });
