/**
 * Router indirection: modules build routers through newRouter() so the SAME module code runs
 *  - on desktop/dev: a real Express Router (this file)
 *  - on Android:     the in-process MiniRouter (routerFactory.mini.ts, swapped by the Vite alias)
 * AppRouter is the structural subset both satisfy; nothing may use Express-only APIs on it.
 */
import { Router as ExpressRouter } from 'express';

export interface AppRouter {
  use(...args: unknown[]): AppRouter;
  get(...args: unknown[]): AppRouter;
  post(...args: unknown[]): AppRouter;
  put(...args: unknown[]): AppRouter;
  patch(...args: unknown[]): AppRouter;
  delete(...args: unknown[]): AppRouter;
}

export const newRouter = (): AppRouter => ExpressRouter() as unknown as AppRouter;
