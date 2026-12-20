import type { Request, Response } from 'express';
import { newRouter, type AppRouter } from '../../core/http/routerFactory';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { T } from './treasury.schema';
import type { TreasuryService } from './treasury.service';

/**
 * Mounted at /api/treasury. Money = integer piastres; the ledgers are append-only (corrections are new rows).
 *  GET  /summary                       balances + this month's movement (Africa/Cairo month)
 *  PUT  /shop-capital                  { amount }   the shop's capital as a fixed number (compared on screen with drawer + goods)
 *  GET  /capital/transactions          ?kind&from&to&page&pageSize  (newest first, with running balance)
 *  POST /capital/deposit               { amount, note? }
 *  POST /capital/withdraw              { amount, note? }   refused above the capital balance
 *  POST /capital/adjust                { newBalance, note? }   books the difference
 *  GET  /profits/transactions          same filters
 *  POST /profits/withdraw              { amount, note? }   refused above the profit balance (rule 6)
 *  POST /profits/transfer              { amount, note? }   profit → capital, one transaction
 *  POST /profits/adjust                { newBalance, note? }
 */
export function createTreasuryRouter(svc: TreasuryService): AppRouter {
  const r = newRouter();
  const page = (kind: 'capital' | 'profit') => async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof T.capitalList>(res);
    const p = { ...(q.kind ? { kind: q.kind } : {}), ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), limit: q.pageSize, offset: (q.page - 1) * q.pageSize };
    const { rows, total } = kind === 'capital' ? await svc.capitalPage(p) : await svc.profitPage(p);
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  const money = (fn: (b: { amount: number; note?: string | null }) => Promise<unknown>, status = 201) => async (_req: Request, res: Response): Promise<void> => {
    ok(res, await fn(valid<typeof T.money>(res).body), {}, status);
  };
  const adjust = (fn: (b: { newBalance: number; note?: string | null }) => Promise<unknown>) => async (_req: Request, res: Response): Promise<void> => {
    ok(res, await fn(valid<typeof T.adjust>(res).body), {}, 201);
  };

  r.get('/summary', h(async (_req, res) => ok(res, await svc.summary())));
  r.get('/profits/earned', validate(T.profitEarned), h(async (_req, res) => {
    const { query } = valid<typeof T.profitEarned>(res);
    ok(res, { earned: await svc.profitEarned(query.from, query.to) });
  }));
  r.put('/shop-capital', validate(T.shopCapital), h(async (_req, res) => ok(res, await svc.setShopCapital(valid<typeof T.shopCapital>(res).body))));
  r.get('/capital/transactions', validate(T.capitalList), h(page('capital')));
  r.post('/capital/deposit', validate(T.money), h(money((b) => svc.deposit(b))));
  r.post('/capital/withdraw', validate(T.money), h(money((b) => svc.withdraw(b))));
  r.post('/capital/adjust', validate(T.adjust), h(adjust((b) => svc.adjustCapital(b))));
  r.get('/profits/transactions', validate(T.profitList), h(page('profit')));
  r.post('/profits/withdraw', validate(T.money), h(money((b) => svc.withdrawProfit(b))));
  r.post('/profits/transfer', validate(T.money), h(money((b) => svc.transferProfitToCapital(b))));
  r.post('/profits/adjust', validate(T.adjust), h(adjust((b) => svc.adjustProfit(b))));
  return r;
}
