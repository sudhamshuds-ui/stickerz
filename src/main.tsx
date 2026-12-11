import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import './index.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <Toaster
      position="top-center"
      offset={64}
      toastOptions={{
        style: {
          borderRadius: '9999px',
          padding: '8px 14px',
          fontSize: '13px',
          background: 'rgba(255, 255, 255, 0.84)',
          backdropFilter: 'blur(18px) saturate(180%)',
          border: 'none',
          boxShadow:
            'inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 0 0 1px rgba(31, 30, 28, 0.08), 0 10px 26px -6px rgba(40, 32, 20, 0.14)',
        },
      }}
    />
  </StrictMode>,
);
