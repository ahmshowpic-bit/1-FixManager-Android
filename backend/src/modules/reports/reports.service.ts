import { localDateKey } from '../../core/utils/dates';
import type { DashboardData, ForecastData, PeriodKind, ReportSummary } from '../../../../shared/types/reports';
import { buildForecast } from './forecast';
import { cairoDayRange, cairoDayStart, cairoMonthKey, cairoToday, dayKeys, resolveMonth, resolvePeriod, shiftMonthKey } from './periods';
import type { ReportRepository } from './reports.repository';

const REPAIR_PROFIT_KINDS = ['repair_collection', 'repair_adjustment', 'repair_reversal'];

export class ReportService {
  constructor(private readonly repo: ReportRepository) {}

  /**
   * The home screen for one Cairo month (`monthKey` "YYYY-MM"; none = the current month).
   * Month-scoped: the repair counts, what customers still owe, the debtors list, the latest repairs (all by the month the device was RECEIVED —
   * a device never leaves its month) and the month's profit (by the month the money was collected). Balances (drawer, profit balance, stock,
   * suppliers) are "right now" figures and are the same whichever month is shown. Nothing here writes.
   */
  async dashboard(now: Date = new Date(), monthKey?: string): Promise<DashboardData> {
    const today = cairoDayRange(cairoToday(now));
    const month = resolveMonth(monthKey, now);
    const counts = await this.repo.repairCounts(month.from, month.to);
    return {
      generatedAt: now.toISOString(),
      month: { key: month.key, isCurrent: month.isCurrent, from: month.from, to: month.to },
      activity: {
        received: await this.repo.receivedBetween(month.from, month.to), delivered: await this.repo.deliveredBetween(month.from, month.to),
        collected: await this.repo.collectedBetween(month.from, month.to),
      },
      repairs: {
        ...counts, outstanding: await this.repo.outstandingRepairs(month.from, month.to),
        receivedToday: await this.repo.receivedBetween(today.from, today.to), deliveredToday: await this.repo.deliveredBetween(today.from, today.to),
        collectedToday: await this.repo.collectedBetween(today.from, today.to),
      },
      stock: await this.repo.stockStats(),
      alerts: await this.repo.stockAlerts(8),
      treasury: {
        capital: await this.repo.balance('capital_transactions'), profit: await this.repo.balance('profit_transactions'),
        monthProfit: await this.repo.sumKind('profit_transactions', REPAIR_PROFIT_KINDS, month.from, month.to),
      },
      debtors: await this.repo.debtors(5, month.from, month.to),
      suppliers: await this.repo.suppliersOwed(),
      lastBackupAt: await this.repo.lastBackupAt(),
      recent: (await this.repo.recentRepairs(6, month.from, month.to)).map((r) => ({
        id: r.id, deviceCode: r.deviceCode, customerName: r.customerName, device: r.deviceModel || r.deviceType,
        status: r.status, isFailed: r.isFailed, total: r.total, remaining: r.remaining, receivedAt: r.receivedAt,
      })),
    };
  }

  /** One report for a period (Cairo days): repairs, money movement, day-by-day figures, best-selling parts, debts, low stock. */
  async summary(kind: PeriodKind, custom?: { from?: string; to?: string }, now: Date = new Date()): Promise<ReportSummary> {
    const p = resolvePeriod(kind, now, custom);
    const { from, to } = p;

    const daily = new Map(dayKeys(from, to).map((d) => [d, { day: d, received: 0, collected: 0, profit: 0 }]));
    for (const t of await this.repo.receivedTimes(from, to)) { const d = daily.get(localDateKey(t)); if (d) d.received++; }
    for (const r of await this.repo.paymentRows(from, to)) { const d = daily.get(localDateKey(r.at)); if (d) d.collected += r.amount; }
    for (const r of await this.repo.repairProfitRows(from, to)) { const d = daily.get(localDateKey(r.at)); if (d) d.profit += r.amount; }

    const abs = Math.abs;
    return {
      period: p,
      repairs: { received: await this.repo.receivedBetween(from, to), delivered: await this.repo.deliveredBetween(from, to), ...(await this.repo.repairTotals(from, to)), collected: await this.repo.collectedBetween(from, to) },
      treasury: {
        capital: {
          deposits: await this.repo.sumKind('capital_transactions', ['deposit'], from, to),
          withdrawals: abs(await this.repo.sumKind('capital_transactions', ['withdraw'], from, to)),
          stockSpend: abs(await this.repo.sumKind('capital_transactions', ['stock_purchase', 'supplier_payment'], from, to)),
        },
        profit: {
          earned: await this.repo.sumKind('profit_transactions', REPAIR_PROFIT_KINDS, from, to),
          withdrawn: abs(await this.repo.sumKind('profit_transactions', ['withdraw'], from, to)),
          transferred: abs(await this.repo.sumKind('profit_transactions', ['transfer_to_capital'], from, to)),
        },
      },
      daily: [...daily.values()],
      topItems: await this.repo.topItems(from, to, 10),
      stock: await this.repo.stockStats(),
      lowStock: await this.repo.stockAlerts(30),
      debtors: await this.repo.debtors(10),
      supplierDebts: await this.repo.supplierDebts(10),
    };
  }

  /** Month-by-month figures for the last `months` Cairo months, a profit forecast and plain-language advice (see forecast.ts for the method). */
  async forecast(months = 12, now: Date = new Date()): Promise<ForecastData> {
    const currentKey = cairoMonthKey(now);
    const monthKeys = Array.from({ length: months }, (_, i) => shiftMonthKey(currentKey, i - (months - 1)));
    const from = cairoDayStart(`${monthKeys[0]}-01`);
    const to = resolveMonth(currentKey, now).to;
    const ready = await this.repo.readyDevices();
    const top = (await this.repo.debtors(1))[0];
    const since90 = new Date(now.getTime() - 90 * 86_400_000).toISOString();
    return buildForecast({
      now, monthKeys, firstActivityAt: await this.repo.firstReceivedAt(),
      rows: {
        received: await this.repo.receivedTimes(from, to), delivered: await this.repo.deliveredTimes(from, to), payments: await this.repo.paymentRows(from, to),
        sales: await this.repo.salesRows(from, to), profit: await this.repo.repairProfitRows(from, to),
      },
      facts: {
        outstanding: await this.repo.outstandingRepairs(), topDebtor: top ? { name: top.name, outstanding: top.outstanding } : null,
        readyDevices: { count: ready.count, oldestDays: ready.oldestSince ? Math.max(0, Math.floor((now.getTime() - Date.parse(ready.oldestSince)) / 86_400_000)) : null },
        shortItems: await this.repo.soldShortItems(since90, now.toISOString(), 6),
      },
    });
  }
}
