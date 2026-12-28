import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import { S } from './inventory.schema';
import type { InventoryService } from './inventory.service';

export class InventoryController {
  constructor(private readonly svc: InventoryService) {}

  search = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof S.search>(res);
    ok(res, await this.svc.search({ q: q.q, categoryId: q.categoryId, inStockOnly: q.inStockOnly, limit: q.limit, ...(q.kinds ? { kinds: q.kinds } : {}) }));
  };

  list = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof S.list>(res);
    const { rows, total } = await this.svc.list({ q: q.q, categoryId: q.categoryId, stockStatus: q.status, limit: q.pageSize, offset: (q.page - 1) * q.pageSize, ...(q.kind ? { kind: q.kind } : {}) });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  get = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.getItem(valid<typeof S.get>(res).params.id)); };
  create = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.create(valid<typeof S.create>(res).body), {}, 201); };
  update = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.update>(res);
    ok(res, await this.svc.update(params.id, body));
  };
  remove = async (_req: Request, res: Response): Promise<void> => {
    await this.svc.remove(valid<typeof S.remove>(res).params.id);
    ok(res, { deleted: true });
  };
  adjust = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.adjust>(res);
    ok(res, await this.svc.adjust(params.id, body));
  };
  purchase = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.purchase>(res);
    ok(res, await this.svc.purchaseFromCapital(params.id, body), {}, 201);
  };
  movements = async (_req: Request, res: Response): Promise<void> => {
    const { params, query: q } = valid<typeof S.movements>(res);
    const { rows, total } = await this.svc.movements(params.id, q.page, q.pageSize);
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };

  stats = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.stats()); };
  tools = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof S.tools>(res);
    const { rows, total } = await this.svc.tools({ q: q.q, type: q.type, limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  toolsStats = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.toolsStats()); };
  cashPurchase = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.cashPurchase(valid<typeof S.cashPurchase>(res).body), {}, 201); };
  alerts = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.alerts()); };
  brands = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.brands()); };
  models = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof S.models>(res);
    ok(res, await this.svc.suggestModels(q.q, q.limit));
  };

  categories = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.listCategories()); };
  createCategory = async (_req: Request, res: Response): Promise<void> => {
    const { body } = valid<typeof S.categoryCreate>(res);
    ok(res, await this.svc.createCategory(body.name, body.isScreen), {}, 201);
  };
  renameCategory = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.categoryRename>(res);
    ok(res, await this.svc.renameCategory(params.id, body.name));
  };
  removeCategory = async (_req: Request, res: Response): Promise<void> => {
    await this.svc.removeCategory(valid<typeof S.categoryRemove>(res).params.id);
    ok(res, { deleted: true });
  };
}
