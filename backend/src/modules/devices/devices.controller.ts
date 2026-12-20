import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import type { ApiMeta } from '../../../../shared/types/common';
import { S } from './devices.schema';
import type { DevicesService } from './devices.service';
import type { Warning } from './types';

const metaOf = (warnings: Warning[], extra: ApiMeta = {}): ApiMeta => (warnings.length ? { ...extra, warnings } : extra);

/** Thin HTTP layer: read validated input, call the service, wrap the result. No business logic here. */
export class DevicesController {
  constructor(private readonly svc: DevicesService) {}

  list = async (_req: Request, res: Response): Promise<void> => {
    const { query: q } = valid<typeof S.list>(res);
    const { rows, total } = await this.svc.list({
      status: q.status, customerId: q.customerId, q: q.q, owingOnly: q.owing, quickOnly: q.quick, receivedFrom: q.from, receivedTo: q.to,
      limit: q.pageSize, offset: (q.page - 1) * q.pageSize,
    });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };

  summary = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.summary()); };

  byCode = async (_req: Request, res: Response): Promise<void> => {
    ok(res, await this.svc.getByCode(valid<typeof S.byCode>(res).params.code));
  };

  get = async (_req: Request, res: Response): Promise<void> => { ok(res, await this.svc.getDetails(valid<typeof S.get>(res).params.id)); };

  create = async (_req: Request, res: Response): Promise<void> => {
    const r = await this.svc.create(valid<typeof S.create>(res).body);
    ok(res, r.data, metaOf(r.warnings), 201);
  };

  createQuick = async (_req: Request, res: Response): Promise<void> => {
    const r = await this.svc.createQuick(valid<typeof S.createQuick>(res).body);
    ok(res, r.data, metaOf(r.warnings), 201);
  };

  convertQuick = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.convertQuick>(res);
    const r = await this.svc.convertQuick(params.id, body);
    ok(res, r.data, metaOf(r.warnings));
  };

  updateInfo = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.updateInfo>(res);
    const r = await this.svc.updateInfo(params.id, body);
    ok(res, r.data, metaOf(r.warnings));
  };

  updatePricing = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.updatePricing>(res);
    const r = await this.svc.updatePricing(params.id, body);
    ok(res, r.data, metaOf(r.warnings));
  };

  changeStatus = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.changeStatus>(res);
    const r = await this.svc.changeStatus(params.id, body.status, body.note);
    ok(res, r.data, metaOf(r.warnings));
  };

  addParts = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.addParts>(res);
    const r = await this.svc.addParts(params.id, body.parts);
    ok(res, r.data, metaOf(r.warnings), 201);
  };

  removePart = async (_req: Request, res: Response): Promise<void> => {
    const { params, query } = valid<typeof S.removePart>(res);
    const r = await this.svc.removePart(params.id, params.lineId, query.restoreStock);
    ok(res, r.data, metaOf(r.warnings));
  };

  addPayment = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.addPayment>(res);
    const r = await this.svc.addPayment(params.id, body);
    ok(res, r.data, metaOf(r.warnings), 201);
  };

  updatePayment = async (_req: Request, res: Response): Promise<void> => {
    const { params, body } = valid<typeof S.updatePayment>(res);
    const r = await this.svc.updatePayment(params.id, params.paymentId, body);
    ok(res, r.data, metaOf(r.warnings));
  };

  deletePayment = async (_req: Request, res: Response): Promise<void> => {
    const { params } = valid<typeof S.deletePayment>(res);
    const r = await this.svc.deletePayment(params.id, params.paymentId);
    ok(res, r.data, metaOf(r.warnings));
  };

  remove = async (_req: Request, res: Response): Promise<void> => {
    const { params, query } = valid<typeof S.remove>(res);
    const r = await this.svc.remove(params.id, { restoreStock: query.restoreStock, reverseMoney: query.reverseMoney });
    ok(res, r.data, metaOf(r.warnings));
  };

  /** «ادمجهم»: two copies of the same repair become one, money and parts and the phone number carried across. */
  mergeDuplicate = async (_req: Request, res: Response): Promise<void> => {
    const { params } = valid<typeof S.duplicate>(res);
    const r = await this.svc.mergeDuplicate(params.id);
    ok(res, r.data, metaOf(r.warnings));
  };

  /** «سيبهم»: the pair is answered and never raised again; nothing is changed. */
  leaveDuplicate = async (_req: Request, res: Response): Promise<void> => {
    const { params } = valid<typeof S.duplicate>(res);
    const r = await this.svc.leaveDuplicate(params.id);
    ok(res, r.data);
  };
}
