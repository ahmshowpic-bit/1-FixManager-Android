import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/lib/personalEdition',()=>({PERSONAL_ANDROID:true}));
vi.mock('../src/api/transport',()=>({AxiosError: class extends Error {},transportCall:vi.fn(async()=>({status:200,body:{success:true,data:{}}}))}));
import { createQueryClient } from '../src/lib/queryClient';
import { affectedCacheRoots, isPrivateCache } from '../src/lib/cachePolicy';
import { request } from '../src/api/client';

describe('Android in-memory cache',()=>{
 it('retains for session navigation, never persistent, and refreshes write dependencies',async()=>{
  const c=createQueryClient();expect(c.getDefaultOptions().queries?.staleTime).toBe(60000);expect(c.getDefaultOptions().queries?.gcTime).toBe(1800000);
  const fn=vi.fn(async()=>5);await c.fetchQuery({queryKey:['dashboard','current'],queryFn:fn});await c.fetchQuery({queryKey:['dashboard','current'],queryFn:fn});expect(fn).toHaveBeenCalledTimes(1);
  c.setQueryData(['reports','today'],3);c.setQueryData(['treasury','summary'],4);c.setQueryData(['inventory','cards',{}],{pages:[]});
  await request({method:'POST',url:'/inventory/items/1/purchase',data:{quantity:1}});
  for(const root of ['dashboard','reports','treasury','inventory'])expect(c.getQueryCache().find({queryKey:[root],exact:false})?.state.isInvalidated).toBe(true);
  await c.fetchQuery({queryKey:['dashboard','current'],queryFn:fn});expect(fn).toHaveBeenCalledTimes(2);
  c.setQueryData(['settings'],{pinEnabled:true});c.setQueryData(['settings','backups'],['private']);
  await request({method:'POST',url:'/settings/auth/logout'});
  expect(c.getQueryData(['dashboard','current'])).toBeUndefined();expect(c.getQueryData(['settings','backups'])).toBeUndefined();expect(c.getQueryData(['settings'])).toEqual({pinEnabled:true});
  c.setQueryData(['inventory','cards',{}],{pages:[]});await request({method:'POST',url:'/settings/backups/example/restore'});expect(c.getQueryData(['inventory','cards',{}])).toBeUndefined();c.clear();
 });
 it('covers repair sales, invoice purchases, treasury edits and private subkeys',()=>{
  for(const u of ['/repairs/1/payments','/suppliers/2/invoices','/treasury/capital/deposit'])expect(affectedCacheRoots(u)).toContain('dashboard');
  expect(affectedCacheRoots('/repairs/1/parts')).toContain('treasury');expect(affectedCacheRoots('/suppliers/2/invoices')).toContain('inventory');
  expect(isPrivateCache(['settings'])).toBe(false);expect(isPrivateCache(['settings','backups'])).toBe(true);
 });
});
