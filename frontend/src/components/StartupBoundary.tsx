import { Component, Fragment, type ReactNode } from 'react';
import { startupDiagnostic, type StartupDiagnostic } from '@/lib/startupDiagnostic';

/** Never a blank screen: any startup/render failure shows a formal Arabic
 *  error state, a copyable safe diagnostic code, and a retry that remounts
 *  the app (a second failure reloads the page fully). */
export class StartupBoundary extends Component<
  { children: ReactNode },
  { diagnostic: StartupDiagnostic | null; attempt: number; copied: boolean }
> {
  state = { diagnostic: null as StartupDiagnostic | null, attempt: 0, copied: false };
  static getDerivedStateFromError(error: unknown): { diagnostic: StartupDiagnostic } {
    return { diagnostic: startupDiagnostic(error) };
  }
  componentDidCatch(error: unknown): void {
    console.warn('[FixManager] startup failure', startupDiagnostic(error).code);
  }
  private retry = (): void => {
    if (this.state.attempt >= 1) { window.location.reload(); return; }
    this.setState((s) => ({ diagnostic: null, attempt: s.attempt + 1, copied: false }));
  };
  private copy = async (): Promise<void> => {
    const text = this.state.diagnostic?.copyText;
    if (!text) return;
    try { await navigator.clipboard.writeText(text); this.setState({ copied: true }); }
    catch { /* clipboard unavailable: the code stays visible to read out */ }
  };
  render(): ReactNode {
    const { diagnostic, attempt, copied } = this.state;
    if (!diagnostic) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    return (
      <div dir="rtl" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, textAlign: 'center', fontFamily: 'sans-serif' }}>
        <h1 style={{ fontSize: 20, fontWeight: 800 }}>تعذّر فتح التطبيق</h1>
        <p style={{ color: '#555', maxWidth: 360 }}>حدث خطأ غير متوقع. بياناتك محفوظة ولم تُحذف. أعد المحاولة، ولا تحذف بيانات التطبيق.</p>
        <p style={{ color: '#555', maxWidth: 360, fontSize: 13 }}>
          إذا تكرر الخطأ انسخ رمز التشخيص وأرسله للدعم:
          <span dir="ltr" style={{ display: 'block', marginTop: 6, fontWeight: 800, letterSpacing: 1 }}>{diagnostic.code}</span>
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button type="button" onClick={this.retry}
            style={{ background: '#4f46e5', color: '#fff', border: 0, borderRadius: 12, padding: '12px 28px', fontWeight: 700 }}>
            إعادة المحاولة
          </button>
          <button type="button" onClick={() => void this.copy()}
            style={{ background: 'transparent', color: '#4f46e5', border: '1px solid #4f46e5', borderRadius: 12, padding: '12px 20px', fontWeight: 700 }}>
            {copied ? 'تم النسخ' : 'نسخ رمز التشخيص'}
          </button>
        </div>
      </div>
    );
  }
}
