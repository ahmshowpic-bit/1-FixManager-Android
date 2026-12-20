import '@fontsource-variable/cairo';
import './styles/index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { App } from './App';
import { StartupBoundary } from './components/StartupBoundary';
import { UpdateGate } from './components/UpdateGate';
import { installAppHaptics, setHapticsEnabled } from './lib/haptics';
import { PhoneFeatures, phoneAvailable } from './lib/phoneFeatures';
import { createQueryClient, registerQueryClient } from './lib/queryClient';

const queryClient = createQueryClient();
registerQueryClient(queryClient);
if (phoneAvailable) {
  setHapticsEnabled(true);
  installAppHaptics();
  window.setTimeout(() => { void PhoneFeatures.requestNotificationsOnce().catch(() => {}); }, 1200);
}

document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar';
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <StartupBoundary><App /></StartupBoundary>
      <UpdateGate />
      <Toaster dir="rtl" position="top-center" closeButton mobileOffset={{ top: 10 }} offset={{ top: 10 }} />
    </QueryClientProvider>
  </StrictMode>,
);
