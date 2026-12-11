import appIcon from '@/assets/app-icon.png';
import './page-loader.css';

/** Used only while the page has no data. No artificial delay or progress percentage. */
export function PageLoader() {
  return <div data-page-loader role="status" aria-live="polite" className="page-loader">
    <div className="page-loader-mark" aria-hidden="true"><span/><img src={appIcon} width={64} height={64} alt=""/></div>
    <strong dir="ltr">FIX MANAGER</strong>
    <p>بنجهّز تفاصيل شغلك</p>
    <div className="page-loader-track" aria-hidden="true"><i/></div>
    <span className="sr-only">جارٍ تحميل بيانات الصفحة</span>
  </div>;
}
