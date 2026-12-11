import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import { C } from './parties.schema';
import type { CustomerService } from './parties.service';

export class CustomersController {
  constructor(private readonly svc: CustomerService) {}

  list = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof C.list>(res);
    const { rows, total } = await this.svc.list({ q: q.q, owingOnly: q.owing, limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  summary = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.summary()); };
  get = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.get(valid<typeof C.get>(res).params.id)); };
  create = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.create(valid<typeof C.create>(res).body), {}, 201); };
  update = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof C.update>(res);
    ok(res, await this.svc.update(params.id, body));
  };
  pin = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof C.pin>(res);
    ok(res, await this.svc.setPinned(params.id, body.pinned));
  };
  remove = async (_req: Request, res: Response): Promise<void> => {
    await this.svc.remove(valid<typeof C.remove>(res).params.id);
    ok(res, { deleted: true });
  };
}
