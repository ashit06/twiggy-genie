import { useEffect, useState } from 'react';

// Owner: lane F. Phase 0 shell only: proves the build and that the server
// serves it. Replace with the screens in LLD 9.
export function App() {
  const [health, setHealth] = useState<'checking' | 'up' | 'down'>('checking');
  useEffect(() => {
    fetch('/healthz')
      .then((r) => setHealth(r.ok ? 'up' : 'down'))
      .catch(() => setHealth('down'));
  }, []);
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 640, margin: '4rem auto', padding: '0 1rem' }}>
      <h1>Twiggy Genie</h1>
      <p>Food ordering with an assistant that asks before it orders.</p>
      <p>
        Server: <strong data-testid="health">{health}</strong>
      </p>
    </main>
  );
}
