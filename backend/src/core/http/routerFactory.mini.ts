/** Android build of routerFactory.ts (swapped in by the Vite alias): in-process routers, no HTTP. */
import { MiniRouter } from '../../bridge/miniexpress';

export interface AppRouter {
  use(...args: unknown[]): AppRouter;
  get(...args: unknown[]): AppRouter;
  post(...args: unknown[]): AppRouter;
  put(...args: unknown[]): AppRouter;
  patch(...args: unknown[]): AppRouter;
  delete(...args: unknown[]): AppRouter;
}

export const newRouter = (): AppRouter => new MiniRouter() as unknown as AppRouter;
