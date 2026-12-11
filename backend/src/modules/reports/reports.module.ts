import { newRouter, type AppRouter } from '../../core/http/routerFactory';
import { z } from 'zod';
import type { ADb } from '../../core/database/adb';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { PERIOD_KINDS } from '../../../../shared/types/reports';
import { ReportRepository } from './reports.repository';
import { ReportService } from './reports.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'تاريخ غير صالح (YYYY-MM-DD)');
const S = {
  dashboard: { query: z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'شهر غير صالح (YYYY-MM)').optional() }) },
  forecast: { query: z.strictObject({ months: z.coerce.number().int().min(3, 'أقل عدد شهور 3').max(24, 'أقصى عدد شهور 24').default(12) }) },
  summary: {
    query: z.strictObject({
      period: z.enum(PERIOD_KINDS, { error: 'فترة غير صالحة' }).default('month'),
      from: day.optional(),
      to: day.optional(),
    }),
  },
} as const;

/**
 * Read-only. Money = integer piastres; days are Africa/Cairo calendar days.
 *  GET /api/dashboard?month=YYYY-MM           the home screen for that month (none = this month; future months are refused)

 *  GET /api/reports/forecast?months=3..24     month-by-month figures, profit forecast and advice (read-only statistics)
 *  GET /api/reports/summary?period=&from=&to= period = today | yesterday | last7 | month | last_month | custom (from/to = first/last day, inclusive)
 */
export function createReportsModule(deps: { db: ADb }): { service: ReportService; dashboardRouter: AppRouter; reportsRouter: AppRouter } {
  const service = new ReportService(new ReportRepository(deps.db));
  const dashboardRouter = newRouter();
  dashboardRouter.get('/', validate(S.dashboard), h(async (_req, res) => {
    const { query: q } = valid<typeof S.dashboard>(res);
    ok(res, await service.dashboard(new Date(), q.month));
  }));
  const reportsRouter = newRouter();
  reportsRouter.get('/summary', validate(S.summary), h(async (_req, res) => {
    const { query: q } = valid<typeof S.summary>(res);
    ok(res, await service.summary(q.period, { ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) }));
  }));
  reportsRouter.get('/forecast', validate(S.forecast), h(async (_req, res) => {
    const { query: q } = valid<typeof S.forecast>(res);
    ok(res, await service.forecast(q.months));
  }));
  return { service, dashboardRouter, reportsRouter };
}
