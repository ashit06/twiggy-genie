import type { Page } from '@playwright/test';

/**
 * A focused accessibility audit run in the page (no axe-core is installed;
 * see the lane F handoff). It reports the serious, objective problems:
 * controls without an accessible name, form fields without a label, duplicate
 * ids, a missing lang or h1, positive tabindex, unlabelled meaningful SVGs,
 * and text below WCAG AA contrast (4.5:1, or 3:1 for large text).
 */
export async function audit(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
    const textOf = (id: string) => document.getElementById(id)?.textContent?.trim() ?? '';
    const name = (el: Element): string => {
      const aria = el.getAttribute('aria-label')?.trim();
      if (aria) return aria;
      const by = el.getAttribute('aria-labelledby');
      if (by) return by.split(/\s+/).map(textOf).join(' ').trim();
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        if (el.labels && el.labels.length) return [...el.labels].map((l) => l.textContent?.trim() ?? '').join(' ');
        return el.getAttribute('title')?.trim() ?? '';
      }
      return (el.textContent ?? '').trim() || el.getAttribute('title')?.trim() || '';
    };

    if (!document.documentElement.lang) problems.push('html has no lang');
    if (!document.querySelector('h1')) problems.push('page has no h1');

    for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=dialog], summary')) {
      if (!visible(el) && !(el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox'))) continue;
      if (!name(el)) problems.push(`no accessible name: ${describe(el)}`);
    }
    const ids = new Map<string, number>();
    for (const el of document.querySelectorAll('[id]')) ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
    for (const [id, count] of ids) if (count > 1) problems.push(`duplicate id: ${id}`);
    for (const el of document.querySelectorAll('[tabindex]')) if (Number(el.getAttribute('tabindex')) > 0) problems.push(`positive tabindex: ${describe(el)}`);
    for (const svg of document.querySelectorAll('svg')) {
      if (svg.getAttribute('aria-hidden') === 'true' || svg.closest('[aria-hidden="true"]')) continue;
      if (!svg.getAttribute('aria-label') && !svg.getAttribute('role')) problems.push(`svg without aria-hidden or label inside ${describe(svg.parentElement!)}`);
    }

    const parse = (c: string): [number, number, number, number] => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return [0, 0, 0, 0];
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    const background = (el: Element): number[] => {
      let layers: number[][] = [];
      for (let e: Element | null = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c[3] > 0) {
          layers.push(c);
          if (c[3] >= 1) break;
        }
      }
      if (!layers.length || (layers[layers.length - 1]![3] ?? 1) < 1) layers = [...layers, [255, 255, 255, 1]];
      let out = layers[layers.length - 1]!.slice(0, 3);
      for (let i = layers.length - 2; i >= 0; i--) {
        const [r, g, b, a] = layers[i]!;
        out = [r! * a! + out[0]! * (1 - a!), g! * a! + out[1]! * (1 - a!), b! * a! + out[2]! * (1 - a!)];
      }
      return out;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !(node.textContent ?? '').trim()) continue;
      seen.add(el);
      if (!visible(el) || el.closest('.visually-hidden, [aria-hidden="true"], :disabled, [disabled]')) continue;
      const s = getComputedStyle(el);
      if (s.opacity !== '1' || el.closest('.skip-link')) continue;
      const fg = parse(s.color);
      const bg = background(el);
      const blended = [fg[0] * fg[3] + bg[0]! * (1 - fg[3]), fg[1] * fg[3] + bg[1]! * (1 - fg[3]), fg[2] * fg[3] + bg[2]! * (1 - fg[3])];
      const [l1, l2] = [lum(blended), lum(bg)].sort((a, b) => b - a) as [number, number];
      const ratio = (l1 + 0.05) / (l2 + 0.05);
      const size = parseFloat(s.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}: ${describe(el)}`);
    }
    return problems;
  });
}
