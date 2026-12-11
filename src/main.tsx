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
      offset={60}
      toastOptions={{
        style: {
          borderRadius: '9999px',
          padding: '8px 14px',
          fontSize: '13px',
          boxShadow:
            '0 0 0 1px rgba(15, 23, 42, 0.08), 0 10px 26px -6px rgba(15, 23, 42, 0.14)',
        },
      }}
    />
  </StrictMode>,
);
