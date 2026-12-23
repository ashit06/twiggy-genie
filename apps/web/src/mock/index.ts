import { MockServer } from './server';

// MOCK ONLY. Loaded by main.tsx when the app is built with `vite --mode mock`;
// compiled out of every other build. Replaces window.fetch for same-origin
// /api and /healthz requests with the in-browser mock server.

declare global {
  interface Window {
    __twiggyMock?: MockServer;
  }
}

export function installMock(): MockServer {
  // ?mockDelay=ms&mockStage=seconds tune the mock; kept for the tab so reloads keep them.
  const params = new URLSearchParams(window.location.search);
  const saved = JSON.parse(window.sessionStorage.getItem('twiggy-mock-config') ?? '{}') as Partial<Record<'delayMs' | 'stageSeconds', number>>;
  const config = {
    delayMs: Number(params.get('mockDelay') ?? saved.delayMs ?? 12),
    stageSeconds: Number(params.get('mockStage') ?? saved.stageSeconds ?? 6),
  };
  window.sessionStorage.setItem('twiggy-mock-config', JSON.stringify(config));
  const server = new MockServer(config, window.sessionStorage);
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === window.location.origin && (url.pathname.startsWith('/api/') || url.pathname === '/healthz')) {
      return server.handle(request);
    }
    return realFetch(input, init);
  };
  window.__twiggyMock = server;
  console.info('[twiggy] Mock server active: every response is contract-validated. Not for production.');
  return server;
}
