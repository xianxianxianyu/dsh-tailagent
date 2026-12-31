import type { RoomAttachment } from '../../shared/api.ts';

/**
 * HARD SECURITY INVARIANT:
 * Strictly script-only sandbox. NEVER include `allow-same-origin`,
 * `allow-top-navigation`, or `allow-popups`.
 */
export const ARTIFACT_IFRAME_SANDBOX = 'allow-scripts' as const;

export const ARTIFACT_STRICT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none';" as const;

export const ARTIFACT_RESIZE_MSG_TYPE = 'tailagent:artifact-resize' as const;
export const ARTIFACT_THEME_MSG_TYPE = 'tailagent:artifact-theme' as const;

export const ARTIFACT_MIN_HEIGHT = 80;
export const ARTIFACT_MAX_HEIGHT = 760;
export const ARTIFACT_DEFAULT_HEIGHT = 240;
export const ARTIFACT_MAX_ACTIVE_FRAMES = 4;
export const ARTIFACT_MAX_HTML_BYTES = 2 * 1024 * 1024;

export interface ArtifactThemeTokens {
  readonly isDark: boolean;
  readonly colorScheme: 'light' | 'dark';
  readonly vars: Readonly<Record<string, string>>;
}

const DEFAULT_LIGHT_VARS: Readonly<Record<string, string>> = {
  '--ta-canvas-bg': '#f5f3ee',
  '--ta-float-bg': '#ffffff',
  '--ta-float-bg-subtle': '#f4f1ea',
  '--ta-float-border': 'rgba(24, 22, 18, 0.085)',
  '--ta-float-border-strong': 'rgba(24, 22, 18, 0.14)',
  '--ta-accent-amber': '#b46916',
  '--dsw-alias-bg-base': '#ffffff',
  '--dsw-alias-bg-layer-1': '#f7f7f8',
  '--dsw-alias-bg-layer-2': '#efeff1',
  '--dsw-alias-label-primary': '#18181b',
  '--dsw-alias-label-secondary': '#52525b',
  '--dsw-alias-label-tertiary': '#71717a',
  '--dsw-alias-border-l1': 'rgba(24, 24, 27, 0.08)',
  '--dsw-alias-border-l2': 'rgba(24, 24, 27, 0.14)',
  '--dsw-alias-state-business-primary': '#3b66f5',
  '--dsw-alias-state-business-tertiary': 'rgba(59, 102, 245, 0.10)',
  '--dsw-alias-state-success-primary': '#16803c',
  '--dsw-alias-state-warn-primary': '#b46916',
  '--dsw-alias-state-error-primary': '#dc2626',
  '--dsw-font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  '--ds-font-family-code': 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};

const DEFAULT_DARK_VARS: Readonly<Record<string, string>> = {
  '--ta-canvas-bg': '#151517',
  '--ta-float-bg': '#202023',
  '--ta-float-bg-subtle': '#27272a',
  '--ta-float-border': 'rgba(255, 255, 255, 0.08)',
  '--ta-float-border-strong': 'rgba(255, 255, 255, 0.14)',
  '--ta-accent-amber': '#e2a452',
  '--dsw-alias-bg-base': '#151517',
  '--dsw-alias-bg-layer-1': '#1e1e21',
  '--dsw-alias-bg-layer-2': '#27272b',
  '--dsw-alias-label-primary': '#f4f4f5',
  '--dsw-alias-label-secondary': '#a1a1aa',
  '--dsw-alias-label-tertiary': '#71717a',
  '--dsw-alias-border-l1': 'rgba(255, 255, 255, 0.08)',
  '--dsw-alias-border-l2': 'rgba(255, 255, 255, 0.14)',
  '--dsw-alias-state-business-primary': '#6e95ff',
  '--dsw-alias-state-business-tertiary': 'rgba(110, 149, 255, 0.14)',
  '--dsw-alias-state-success-primary': '#34c77b',
  '--dsw-alias-state-warn-primary': '#e2a452',
  '--dsw-alias-state-error-primary': '#f87171',
  '--dsw-font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  '--ds-font-family-code': 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};

const PROPAGATED_TOKEN_NAMES = Object.keys(DEFAULT_LIGHT_VARS);

export function createDefaultThemeTokens(isDark: boolean): ArtifactThemeTokens {
  return {
    isDark,
    colorScheme: isDark ? 'dark' : 'light',
    vars: isDark ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS,
  };
}

export function detectHostThemeTokens(): ArtifactThemeTokens {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return createDefaultThemeTokens(false);
  }
  const html = document.documentElement;
  const body = document.body;
  const dsDarkAttr = body?.getAttribute('data-ds-dark-theme');
  const explicitDark =
    html.classList.contains('dark') ||
    html.getAttribute('data-theme') === 'dark' ||
    html.getAttribute('data-ds-theme') === 'dark' ||
    html.getAttribute('data-ds-theme-source') === 'dark' ||
    body?.getAttribute('data-theme') === 'dark' ||
    (dsDarkAttr !== null && dsDarkAttr !== undefined && dsDarkAttr !== 'false');
  const explicitLight =
    html.classList.contains('light') ||
    html.getAttribute('data-theme') === 'light' ||
    html.getAttribute('data-ds-theme') === 'light' ||
    html.getAttribute('data-ds-theme-source') === 'light' ||
    body?.getAttribute('data-theme') === 'light' ||
    dsDarkAttr === 'false';
  const mediaDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;

  const isDark = explicitDark || (!explicitLight && mediaDark);
  const defaults = isDark ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;

  const probeEl = document.querySelector('.ta-app-root') ?? html;
  const computed = window.getComputedStyle(probeEl);
  const vars: Record<string, string> = {};
  for (const name of PROPAGATED_TOKEN_NAMES) {
    const val = computed.getPropertyValue(name).trim();
    vars[name] = val || defaults[name] || '';
  }

  return {
    isDark,
    colorScheme: isDark ? 'dark' : 'light',
    vars,
  };
}

export function buildThemeTokensCss(tokens: ArtifactThemeTokens): string {
  const decls = Object.entries(tokens.vars)
    .filter(([k, v]) => k.startsWith('--') && v.length > 0 && !/[{};<>]/.test(v))
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');

  return [
    `:root {`,
    `  color-scheme: ${tokens.colorScheme};`,
    decls,
    `}`,
    `html, body {`,
    `  margin: 0;`,
    `  padding: 0;`,
    `  background: transparent;`,
    `  color: var(--dsw-alias-label-primary);`,
    `  font-family: var(--dsw-font-family);`,
    `  font-size: 13px;`,
    `  line-height: 1.5;`,
    `  overflow-x: hidden;`,
    `  -webkit-font-smoothing: antialiased;`,
    `}`,
    `*, *::before, *::after { box-sizing: border-box; }`,
  ].join('\n');
}

export function generateArtifactFrameToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `ta_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function clampArtifactHeight(height: number): number {
  if (!Number.isFinite(height)) return ARTIFACT_DEFAULT_HEIGHT;
  return Math.max(ARTIFACT_MIN_HEIGHT, Math.min(ARTIFACT_MAX_HEIGHT, Math.ceil(height)));
}

export function parseArtifactResizeMessage(
  data: unknown,
  expectedToken: string,
): number | null {
  if (!expectedToken || data === null || typeof data !== 'object' || Array.isArray(data)) {
    return null;
  }
  const rec = data as Record<string, unknown>;
  if (rec.type !== ARTIFACT_RESIZE_MSG_TYPE) return null;
  if (typeof rec.token !== 'string' || rec.token !== expectedToken) return null;
  if (typeof rec.height !== 'number' || !Number.isFinite(rec.height) || rec.height <= 0) {
    return null;
  }
  return clampArtifactHeight(rec.height);
}

export function shouldDefaultCollapseArtifact(params: {
  readonly isSameAccountSender: boolean;
}): boolean {
  return !params.isSameAccountSender;
}

export function isHtmlAttachment(att: Pick<RoomAttachment, 'mimeType' | 'name'>): boolean {
  const mime = (att.mimeType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return true;
  return /\.(?:html|htm)$/i.test(att.name ?? '');
}

function buildBootstrapScript(token: string): string {
  const safeToken = JSON.stringify(token);
  return [
    `<script>`,
    `(function(){`,
    `var TOKEN=${safeToken};`,
    `var lastH=0;`,
    `function measure(){`,
    `  var b=document.body;`,
    `  if(!b)return;`,
    `  var rectH=Math.ceil(b.getBoundingClientRect().height);`,
    `  var h=Math.max(rectH,b.scrollHeight,b.offsetHeight);`,
    `  if(h>0&&Math.abs(h-lastH)>=1){`,
    `    lastH=h;`,
    `    try{window.parent.postMessage({type:${JSON.stringify(ARTIFACT_RESIZE_MSG_TYPE)},token:TOKEN,height:h},'*');}catch(_){}`,
    `  }`,
    `}`,
    `window.addEventListener('message',function(ev){`,
    `  var d=ev&&ev.data;`,
    `  if(!d||d.type!==${JSON.stringify(ARTIFACT_THEME_MSG_TYPE)}||d.token!==TOKEN)return;`,
    `  if(typeof d.theme==='string'){`,
    `    document.documentElement.setAttribute('data-theme',d.theme);`,
    `    document.documentElement.style.colorScheme=d.theme;`,
    `  }`,
    `  if(typeof d.tokensCss==='string'){`,
    `    var st=document.getElementById('ta-artifact-theme');`,
    `    if(st)st.textContent=d.tokensCss;`,
    `  }`,
    `  measure();`,
    `});`,
    `function boot(){`,
    `  measure();`,
    `  if(typeof ResizeObserver!=='undefined'&&document.body){`,
    `    try{new ResizeObserver(measure).observe(document.body);}catch(_){}`,
    `  }`,
    `  setTimeout(measure,40);`,
    `  setTimeout(measure,180);`,
    `}`,
    `if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',boot);}else{boot();}`,
    `window.addEventListener('load',measure);`,
    `})();`,
    `</script>`,
  ].join('');
}

/**
 * Wrap arbitrary HTML (fragment or full document) inside a strict CSP srcdoc with
 * injected TailAgent/--dsw-* Light/Dark tokens and nonce-authenticated height sync.
 */
export function buildArtifactSrcdoc(params: {
  readonly html: string;
  readonly token: string;
  readonly theme: ArtifactThemeTokens;
}): string {
  // Strip any author-supplied CSP or <base> tags so host CSP & base-uri invariants stay authoritative.
  const stripped = params.html
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '');

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_STRICT_CSP}">`;
  const themeStyle = `<style id="ta-artifact-theme">${buildThemeTokensCss(params.theme)}</style>`;
  const bootstrap = buildBootstrapScript(params.token);
  const headInjection = `${cspMeta}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${themeStyle}`;

  const hasHtmlTag = /<html\b/i.test(stripped);
  const hasHeadTag = /<head\b[^>]*>/i.test(stripped);
  const hasBodyClose = /<\/body>/i.test(stripped);

  if (hasHtmlTag) {
    let doc = stripped;
    // Stamp data-theme on <html>
    doc = doc.replace(/<html\b([^>]*)>/i, (_m, attrs: string) => {
      const cleanedAttrs = attrs.replace(/\s*data-theme\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      return `<html${cleanedAttrs} data-theme="${params.theme.colorScheme}">`;
    });
    if (hasHeadTag) {
      doc = doc.replace(/<head\b[^>]*>/i, (m) => `${m}${headInjection}`);
    } else {
      doc = doc.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${headInjection}</head>`);
    }
    if (hasBodyClose) {
      doc = doc.replace(/<\/body>/i, `${bootstrap}</body>`);
    } else {
      doc = `${doc}${bootstrap}`;
    }
    return doc;
  }

  return [
    '<!DOCTYPE html>',
    `<html data-theme="${params.theme.colorScheme}">`,
    '<head>',
    headInjection,
    '</head>',
    '<body>',
    stripped,
    bootstrap,
    '</body>',
    '</html>',
  ].join('\n');
}

/**
 * Shared LRU pool capping concurrently mounted sandboxed iframes (default max 4).
 * Evicted frames unmount cleanly into a height-preserving placeholder and remount on scroll.
 */
export class ArtifactFramePool {
  private readonly maxActive: number;
  private readonly active = new Map<string, () => void>();

  constructor(maxActive = ARTIFACT_MAX_ACTIVE_FRAMES) {
    this.maxActive = Math.max(1, maxActive);
  }

  acquire(frameId: string, onEvict: () => void): void {
    if (this.active.has(frameId)) {
      this.active.delete(frameId);
      this.active.set(frameId, onEvict);
      return;
    }
    this.active.set(frameId, onEvict);
    while (this.active.size > this.maxActive) {
      const oldestKey = this.active.keys().next().value;
      if (oldestKey === undefined || oldestKey === frameId) break;
      const evictCb = this.active.get(oldestKey);
      this.active.delete(oldestKey);
      try {
        evictCb?.();
      } catch {
        // Never allow eviction callback error to corrupt pool state.
      }
    }
  }

  release(frameId: string): void {
    this.active.delete(frameId);
  }

  isActive(frameId: string): boolean {
    return this.active.has(frameId);
  }

  size(): number {
    return this.active.size;
  }

  activeIds(): string[] {
    return [...this.active.keys()];
  }
}

export const sharedArtifactFramePool = new ArtifactFramePool(ARTIFACT_MAX_ACTIVE_FRAMES);
