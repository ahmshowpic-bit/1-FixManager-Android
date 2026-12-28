import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import { SUP } from './parties.schema';
import type { SupplierService } from './suppliers.service';

export class SuppliersController {
  constructor(private readonly svc: SupplierService) {}

  list = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof SUP.list>(res);
    const rows = await this.svc.list(q.q, q.owing ?? false);
    ok(res, rows, { total: rows.length });
  };
  summary = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.summary()); };
  get = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.get(valid<typeof SUP.get>(res).params.id)); };
  statement = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.statement(valid<typeof SUP.get>(res).params.id)); };
  create = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.create(valid<typeof SUP.create>(res).body), {}, 201); };
  update = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof SUP.update>(res);
    ok(res, await this.svc.update(params.id, body));
  };
  remove = async (_req: Request, res: Response): Promise<void> => {
    await this.svc.remove(valid<typeof SUP.remove>(res).params.id);
    ok(res, { deleted: true });
  };
  purchase = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof SUP.purchase>(res);
    ok(res, await this.svc.addPurchase(params.id, body), {}, 201);
  };
  invoice = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof SUP.invoice>(res);
    ok(res, await this.svc.addInvoice(params.id, body), {}, 201);
  };
  deletePurchase = async (_req: Request, res: Response): Promise<void> => {
    const { params } = valid<typeof SUP.deletePurchase>(res);
    await this.svc.cancelPurchase(params.id, params.purchaseId);
    ok(res, { cancelled: true });
  };
  restorePurchase = async (_req: Request, res: Response): Promise<void> => {
    const { params } = valid<typeof SUP.deletePurchase>(res);
    await this.svc.restorePurchase(params.id, params.purchaseId);
    ok(res, { restored: true });
  };
  returns = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.listReturns(valid<typeof SUP.returns>(res).params.id)); };
  addReturn = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof SUP.addReturn>(res);
    ok(res, await this.svc.addReturn(params.id, body), {}, 201);
  };
  payment = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof SUP.payment>(res);
    ok(res, await this.svc.pay(params.id, body), {}, 201);
  };
}
