import { BarChart3, Boxes, Coins, Hammer, Home, Settings, Truck, Users, Wallet, Wrench, type LucideIcon } from 'lucide-react';

export interface NavItem { to: string; label: string; icon: LucideIcon; ready: boolean }

/** Every section in the app, in sidebar order. Sections that are not built yet are visible but disabled. */
export const NAV: NavItem[] = [
  { to: '/', label: 'الرئيسية', icon: Home, ready: true },
  { to: '/tools', label: 'الأدوات', icon: Hammer, ready: true },
  { to: '/inventory', label: 'المخزون', icon: Boxes, ready: true },
  { to: '/repairs', label: 'الصيانة', icon: Wrench, ready: true },
  { to: '/customers', label: 'العملاء', icon: Users, ready: true },
  { to: '/suppliers', label: 'الموردين', icon: Truck, ready: true },
  { to: '/capital', label: 'الدرج', icon: Wallet, ready: true },
  { to: '/profits', label: 'الأرباح', icon: Coins, ready: true },
  { to: '/reports', label: 'التقارير', icon: BarChart3, ready: true },
  { to: '/settings', label: 'الإعدادات', icon: Settings, ready: true },
];

/** Primary tabs on the phone; everything else lives in the «المزيد» sheet. */
export const MOBILE_PRIMARY = ['/', '/inventory', '/repairs', '/customers'];

/** One rule for "am I on this section?", shared by the sidebar and the phone tabs. */
export const isSectionActive = (to: string, pathname: string): boolean =>
  to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);
