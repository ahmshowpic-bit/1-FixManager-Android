import { Component, type ReactNode } from 'react';

/** Never a blank screen: any startup/render failure shows a formal Arabic
 *  error state with retry instead of white. */
export class StartupBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  componentDidCatch(): void { /* detail stays in console, never customer-facing */ }
  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div dir="rtl" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, textAlign: 'center', fontFamily: 'sans-serif' }}>
        <h1 style={{ fontSize: 20, fontWeight: 800 }}>تعذّر فتح التطبيق</h1>
        <p style={{ color: '#555', maxWidth: 360 }}>حدث خطأ غير متوقع. بياناتك محفوظة ولم تُحذف. أعد المحاولة، ولا تحذف بيانات التطبيق.</p>
        <button type="button" onClick={() => window.location.reload()}
          style={{ background: '#4f46e5', color: '#fff', border: 0, borderRadius: 12, padding: '12px 28px', fontWeight: 700 }}>
          إعادة المحاولة
        </button>
      </div>
    );
  }
}
