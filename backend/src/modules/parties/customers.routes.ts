import { newRouter, type AppRouter } from '../../core/http/routerFactory';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { validate } from '../../core/middleware/validate';
import { CustomersController } from './customers.controller';
import { C } from './parties.schema';
import type { CustomerService } from './parties.service';

/**
 * Mounted at /api/customers. Money = integer piastres.
 *  GET    /          list (q = name or phone, owing=true, page, pageSize) with repairs count / billed / paid / remaining
 *  GET    /search   phone lookup for repairs intake (>=8 digits, max 10)
 *  GET    /summary   { count, owingCount, totalRemaining }
 *  GET    /:id       one customer (+ money)      — his repairs: GET /api/repairs?customerId=:id
 *  POST   /          create (phone must be unique among live customers)
 *  PATCH  /:id       edit
 *  POST   /:id/pin   { pinned: boolean }: pin (تثبيت) / unpin; at most PIN_LIMIT pinned, pinned customers come first in the list
 *  DELETE /:id       soft delete (refused while the customer still owes money)
 */
export function createCustomersRouter(svc: CustomerService): AppRouter {
  const c = new CustomersController(svc);
  const r = newRouter();
  r.get('/', validate(C.list), h(c.list));
  r.get('/search', validate(C.list), h(c.search));
  r.get('/summary', h(c.summary));
  r.post('/', validate(C.create), h(c.create));
  r.get('/:id', validate(C.get), h(c.get));
  r.patch('/:id', validate(C.update), h(c.update));
  r.post('/:id/pin', validate(C.pin), h(c.pin));
  r.delete('/:id', validate(C.remove), h(c.remove));
  return r;
}
