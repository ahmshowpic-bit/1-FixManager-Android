import appIcon from '@/assets/app-icon.png';
import './page-loader.css';
import { LoadingBar } from './LoadingBar';

/** Used only while the page has no data. No artificial delay or progress percentage. */
export function PageLoader() {
  return <div data-page-loader role="status" aria-live="polite" className="page-loader">
    <div className="page-loader-mark" aria-hidden="true"><span/><img src={appIcon} width={64} height={64} alt=""/></div>
    <strong dir="ltr">FIX MANAGER</strong>
    <p>بنجهّز تفاصيل شغلك</p>
    <LoadingBar className="page-loader-bar" />
    <span className="sr-only">جارٍ تحميل بيانات الصفحة</span>
  </div>;
}
