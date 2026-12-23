import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/app.css';
import './styles/screens.css';

async function boot() {
  // Dev and test only: `vite --mode mock` sets __TWIGGY_MOCK__. In a
  // production build the constant is false, so this import is removed.
  if (__TWIGGY_MOCK__) {
    const { installMock } = await import('./mock');
    installMock();
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
