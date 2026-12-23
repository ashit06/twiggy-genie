import { describe, expect, it } from 'vitest';
import { loadConfig, testConfig } from '../src/config';

const local = ['--local'];

describe('loadConfig (Phase 2)', () => {
  it('SERVICES defaults to real; fake stays available; anything else refuses to boot', () => {
    expect(loadConfig({}, local).services).toBe('real');
    expect(loadConfig({ SERVICES: '' }, local).services).toBe('real');
    expect(loadConfig({ SERVICES: 'real' }, local).services).toBe('real');
    expect(loadConfig({ SERVICES: 'FAKE' }, local).services).toBe('fake');
    expect(() => loadConfig({ SERVICES: 'mock' }, local)).toThrow(/SERVICES must be/);
  });

  it('tests stay on the fakes unless they ask for real', () => {
    expect(testConfig().services).toBe('fake');
    expect(testConfig({ services: 'real' }).services).toBe('real');
  });

  it('PUBLIC_BASE_URL wins, then RENDER_EXTERNAL_URL, then localhost', () => {
    expect(loadConfig({ PORT: '4000' }, local).publicBaseUrl).toBe('http://localhost:4000');
    expect(loadConfig({ RENDER_EXTERNAL_URL: 'https://x.onrender.com' }, local).publicBaseUrl).toBe('https://x.onrender.com');
    expect(loadConfig({ PUBLIC_BASE_URL: 'https://genie.example', RENDER_EXTERNAL_URL: 'https://x.onrender.com' }, local).publicBaseUrl).toBe('https://genie.example');
  });

  it('without DATABASE_URL, only local mode starts', () => {
    expect(() => loadConfig({}, [])).toThrow(/DATABASE_URL/);
    expect(loadConfig({}, local).local).toBe(true);
  });
});
