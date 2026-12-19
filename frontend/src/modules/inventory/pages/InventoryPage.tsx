import { PageLoader } from '@/components/PageLoader';
import { ErrorState } from '@/components/ErrorState';
import type { InventoryItem } from '@shared/types/inventory';
import { ChevronLeft, ChevronRight, MessageCircle, Plus, Search, Tags } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/Kbd';
import { Card } from '@/components/ui/card';
import { useQuickActions } from '@/layouts/QuickActions';
import { Input, Select } from '@/components/ui/input';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { CategoriesDialog } from '../components/CategoriesDialog';
import { DeleteItemDialog } from '../components/DeleteItemDialog';
import { ItemFormDialog } from '../components/ItemFormDialog';
import { ItemsTable } from '../components/ItemsTable';
import { SendShortagesDialog } from '../components/SendShortagesDialog';
import { MovementsDialog } from '../components/MovementsDialog';
import { StockActionDialog, type StockMode } from '../components/StockActionDialog';
import { StockSummary } from '../components/StockSummary';
import { useCategories, useItemCards, useItemList } from '../hooks/useInventory';
import { LockedFeature, LockedSection, useFeatureLocked } from '@/modules/license/components/FeatureLocked';

const PAGE_SIZE = 25;
const ANDROID = import.meta.env.VITE_ANDROID_PERSONAL === 'true';
const STATUSES = ['out', 'low', 'ok'] as const;

/** Filters live in the URL (?q=&category=&status=&page=) like the repairs page. */
export function InventoryPage() {
  const [params, setParams] = useSearchParams();
  const status = STATUSES.find((s) => s === params.get('status'));
  const categoryId = Number(params.get('category')) || undefined;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';

  const { openNewItem } = useQuickActions();      // «صنف جديد» (F4) is opened by the app-wide dialog, from any page
  const [formItem, setFormItem] = useState<InventoryItem | undefined>(undefined);   // the item being edited (undefined = closed)
  const [stock, setStock] = useState<{ mode: StockMode; item: InventoryItem } | null>(null);
  const [history, setHistory] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState<InventoryItem | null>(null);
  const [catsOpen, setCatsOpen] = useState(false);
  const [shortagesOpen, setShortagesOpen] = useState(false);
  const shortagesLocked = useFeatureLocked('shortages');
  const inventoryLocked = useFeatureLocked('inventory');
  const shortagesFilterLocked = shortagesLocked && (status === 'low' || status === 'out');

  const patch = (changes: Record<string, string | null>, resetPage = true) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      if (resetPage) n.delete('page');
      return n;
    }, { replace: true });

  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 150);
  useEffect(() => { if (debounced.trim() !== q) patch({ q: debounced.trim() || null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced]);

  const cats = useCategories();
  const filters = { ...(q ? { q } : {}), ...(categoryId ? { categoryId } : {}), ...(status ? { status } : {}) };
  const paged = useItemList({ ...filters, page, pageSize: PAGE_SIZE }, !ANDROID && !inventoryLocked && !shortagesFilterLocked);
  const cards = useItemCards(filters, ANDROID && !inventoryLocked && !shortagesFilterLocked);
  const list = ANDROID ? cards : paged;
  const rows = ANDROID ? cards.data?.pages.flatMap(p => p.rows) ?? [] : paged.data?.rows ?? [];
  const total = ANDROID ? cards.data?.pages[0]?.total ?? 0 : paged.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!(q || categoryId || status);
  const searching = text.trim().length > 0;

  // Inventory and shortages are independent: either one alone still opens its part.
  if (inventoryLocked && shortagesLocked) return <LockedSection title="المخزون" hint="أصنافك وكمياتها وقيمتها ونواقصها." />;
  if (inventoryLocked) return (
    <div className="space-y-5">
      <h1 className="text-2xl font-extrabold">المخزون</h1>
      <LockedFeature locked>
        <Card className="space-y-2 p-4" aria-label="المخزون">
          <h2 className="text-base font-bold">المخزون</h2>
          <p className="text-sm text-muted">أصنافك وكمياتها وقيمتها في مكان واحد.</p>
          <div className="space-y-1.5" aria-hidden="true"><div className="h-3 w-2/3 rounded bg-muted/20" /><div className="h-3 w-1/2 rounded bg-muted/20" /></div>
        </Card>
      </LockedFeature>
      <Button variant="outline" onClick={() => setShortagesOpen(true)}><MessageCircle size={18} />تقرير النواقص</Button>
      <SendShortagesDialog open={shortagesOpen} onOpenChange={setShortagesOpen} />
    </div>
  );
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-extrabold">المخزون</h1>
      <div className="flex items-center gap-2"><div className="relative min-w-0 flex-1">
        <Search size={18} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-primary" />
        <Input aria-label="بحث في المخزون" className="h-11 search-field filter-field border-2 border-primary bg-search ps-10 font-medium text-search-text placeholder:text-search-text/70 focus:bg-card focus:outline-none" placeholder="ابحث عن قطعة أو صنف" value={text} onChange={(e) => setText(e.target.value)} /></div>{searching && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح</Button>}</div>
      {!searching && <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setShortagesOpen(true)}><MessageCircle size={18} />تقرير النواقص</Button>
          <Button variant="outline" onClick={() => setCatsOpen(true)}><Tags size={18} />التصنيفات</Button>
          <Button title="صنف جديد (F4)" onClick={openNewItem}><Plus size={18} />صنف جديد<Kbd>F4</Kbd></Button>
        </div>
      </div>}

      {!searching && <StockSummary status={status} onStatus={(s) => patch({ status: s ?? null })} />}

      <Card className="overflow-hidden">
        {!searching && <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <Select aria-label="تصفية بالتصنيف" className="filter-field w-44" value={categoryId ?? ''} onChange={(e) => patch({ category: e.target.value || null })}>
            <option value="">كل التصنيفات</option>
            {(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select aria-label="تصفية بحالة المخزون" className="filter-field w-40" value={status ?? ''} onChange={(e) => patch({ status: e.target.value || null })}>
            <option value="">كل الحالات</option><option value="ok">متوفر</option><option value="low">منخفض</option><option value="out">نافد</option>
          </Select>
          {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح عوامل التصفية</Button>}
        </div>}

        {shortagesFilterLocked ? (
          <div className="p-4"><LockedFeature locked><Card className="space-y-2 p-4" aria-label="تقرير النواقص"><h2 className="text-base font-bold">النواقص</h2><p className="text-sm text-muted">الأصناف النافدة والمنخفضة مجمّعة حسب التصنيف.</p></Card></LockedFeature></div>
        ) : list.isError && rows.length === 0 ? (
          <ErrorState title="تعذّر تحميل المخزون." error={list.error} onRetry={() => void list.refetch()} />
        ) : list.isPending ? (
          <PageLoader />
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="font-semibold">{filtered ? 'لا توجد أصناف مطابقة' : 'المخزون فارغ'}</p>
            <p className="mt-1 text-sm text-muted">{filtered ? 'غيّر البحث أو امسح عوامل التصفية.' : 'اضغط «صنف جديد» لإضافة أول صنف.'}</p>
          </div>
        ) : (
          <ItemsTable rows={rows} actions={{
            onEdit: (it) => setFormItem(it), onBuy: (it) => setStock({ mode: 'purchase', item: it }), onAdjust: (it) => setStock({ mode: 'adjust', item: it }),
            onHistory: setHistory, onDelete: setDeleting,
          }} />
        )}

        {ANDROID && total > 0 && <div className="space-y-2 border-t border-border p-3 text-center">
          <p className="text-xs text-muted">عرض {rows.length} من {total} صنف</p>
          {cards.hasNextPage && <Button variant="outline" className="min-h-11 w-full" disabled={cards.isFetchingNextPage} onClick={() => void cards.fetchNextPage()}>{cards.isFetchingNextPage ? 'جارٍ التحميل…' : cards.isFetchNextPageError ? 'إعادة محاولة تحميل المزيد' : 'عرض المزيد · 10 أصناف'}</Button>}
          {cards.isFetchNextPageError && <p role="alert" className="text-sm text-danger">تعذّر تحميل المزيد. الأصناف المعروضة محفوظة، حاول مرة أخرى.</p>}
        </div>}
        {!ANDROID && total > 0 && (
          <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-sm text-muted">
            <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} من {total}</span>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="ghost" aria-label="الصفحة السابقة" disabled={page <= 1} onClick={() => patch({ page: String(page - 1) }, false)}><ChevronRight size={18} /></Button>
              <span className="px-2">صفحة {page} / {pages}</span>
              <Button size="icon" variant="ghost" aria-label="الصفحة التالية" disabled={page >= pages} onClick={() => patch({ page: String(page + 1) }, false)}><ChevronLeft size={18} /></Button>
            </div>
          </div>
        )}
      </Card>

      <ItemFormDialog open={formItem !== undefined} onOpenChange={(o) => !o && setFormItem(undefined)} item={formItem ?? null} />
      <StockActionDialog mode={stock?.mode ?? null} item={stock?.item ?? null} onClose={() => setStock(null)} />
      <MovementsDialog item={history} onClose={() => setHistory(null)} />
      <DeleteItemDialog item={deleting} onClose={() => setDeleting(null)} />
      {shortagesLocked && shortagesOpen && (
        <LockedFeature locked>
          <Card className="space-y-2 p-4" aria-label="تقرير النواقص">
            <h2 className="text-base font-bold">تقرير النواقص</h2>
            <p className="text-sm text-muted">الأصناف النافدة والمنخفضة مجمّعة حسب التصنيف، جاهزة للإرسال والمشاركة.</p>
            <div className="space-y-1.5" aria-hidden="true">
              <div className="h-3 w-2/3 rounded bg-muted/20" />
              <div className="h-3 w-1/2 rounded bg-muted/20" />
              <div className="h-3 w-3/5 rounded bg-muted/20" />
            </div>
          </Card>
        </LockedFeature>
      )}
      {!shortagesLocked && <SendShortagesDialog open={shortagesOpen} onOpenChange={setShortagesOpen} />}
      <CategoriesDialog open={catsOpen} onOpenChange={setCatsOpen} />
    </div>
  );
}
