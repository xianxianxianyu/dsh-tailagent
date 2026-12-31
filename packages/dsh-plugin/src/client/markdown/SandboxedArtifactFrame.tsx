import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  FenceCodeBlock,
  IconCloseOutlineRegular,
  writeClipboard,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { TailAgentLocaleKey } from '../locales.ts';
import {
  ARTIFACT_DEFAULT_HEIGHT,
  ARTIFACT_IFRAME_SANDBOX,
  ARTIFACT_THEME_MSG_TYPE,
  buildArtifactSrcdoc,
  buildThemeTokensCss,
  detectHostThemeTokens,
  generateArtifactFrameToken,
  parseArtifactResizeMessage,
  sharedArtifactFramePool,
  shouldDefaultCollapseArtifact,
  type ArtifactThemeTokens,
} from './sandbox-artifact.ts';

type TranslateFn = (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;

interface SandboxedArtifactFrameProps {
  readonly html: string;
  readonly title?: string;
  readonly meta?: string;
  readonly isSameAccountSender: boolean;
  readonly markdownLabels: MarkdownLabels;
  readonly t: TranslateFn;
  readonly downloadUrl?: string;
  readonly downloadName?: string;
  readonly onCopied?: () => void;
  readonly onExpandRequested?: () => void;
}

export function SandboxedArtifactFrame({
  html,
  title,
  meta,
  isSameAccountSender,
  markdownLabels,
  t,
  downloadUrl,
  downloadName,
  onCopied,
  onExpandRequested,
}: SandboxedArtifactFrameProps) {
  const frameId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const modalIframeRef = useRef<HTMLIFrameElement>(null);

  const [collapsed, setCollapsed] = useState(() =>
    shouldDefaultCollapseArtifact({ isSameAccountSender }),
  );
  const [showSource, setShowSource] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inViewport, setInViewport] = useState(true);
  const [poolMounted, setPoolMounted] = useState(false);
  const [frameHeight, setFrameHeight] = useState(ARTIFACT_DEFAULT_HEIGHT);
  const [themeTokens, setThemeTokens] = useState<ArtifactThemeTokens>(() => detectHostThemeTokens());

  const token = useMemo(() => generateArtifactFrameToken(), []);
  const modalToken = useMemo(() => generateArtifactFrameToken(), []);

  // Build initial srcdoc only when HTML or token changes; theme switches sync live via postMessage
  // (plus initialTokens captures the theme at mount time).
  const initialThemeRef = useRef<ArtifactThemeTokens>(themeTokens);
  const srcdoc = useMemo(
    () => buildArtifactSrcdoc({ html, token, theme: initialThemeRef.current }),
    [html, token],
  );
  const modalSrcdoc = useMemo(
    () => buildArtifactSrcdoc({ html, token: modalToken, theme: themeTokens }),
    [html, modalToken, themeTokens],
  );

  // Track viewport intersection with 250px prefetch margin for lazy-mount + LRU pool.
  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInViewport(entry.isIntersecting);
      },
      { rootMargin: '250px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const wantsMount = !collapsed && !showSource && inViewport && html.length > 0;

  useEffect(() => {
    if (!wantsMount) {
      sharedArtifactFramePool.release(frameId);
      setPoolMounted(false);
      return;
    }
    sharedArtifactFramePool.acquire(frameId, () => {
      setPoolMounted(false);
    });
    setPoolMounted(true);
    return () => {
      sharedArtifactFramePool.release(frameId);
    };
  }, [wantsMount, frameId]);

  // Listen for live theme changes on document root/body and media query.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const syncTheme = () => {
      const next = detectHostThemeTokens();
      setThemeTokens((prev) => {
        if (
          prev.isDark === next.isDark &&
          prev.vars['--ta-canvas-bg'] === next.vars['--ta-canvas-bg'] &&
          prev.vars['--dsw-alias-label-primary'] === next.vars['--dsw-alias-label-primary']
        ) {
          return prev;
        }
        return next;
      });
    };

    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-ds-theme', 'style'],
    });
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-ds-dark-theme', 'style'],
      });
    }
    const mql = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    mql?.addEventListener?.('change', syncTheme);
    return () => {
      observer.disconnect();
      mql?.removeEventListener?.('change', syncTheme);
    };
  }, []);

  // Push theme updates into the mounted iframe without reloading it.
  useEffect(() => {
    initialThemeRef.current = themeTokens;
    const target = iframeRef.current?.contentWindow;
    if (!target) return;
    try {
      target.postMessage(
        {
          type: ARTIFACT_THEME_MSG_TYPE,
          token,
          theme: themeTokens.colorScheme,
          tokensCss: buildThemeTokensCss(themeTokens),
        },
        '*',
      );
    } catch {
      // Ignore postMessage failures when iframe is mid-teardown.
    }
  }, [themeTokens, token, poolMounted]);

  // Whitelisted height-sync message listener: strictly checks event.source + per-frame random token.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const nextHeight = parseArtifactResizeMessage(event.data, token);
      if (nextHeight !== null) {
        setFrameHeight(nextHeight);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [token]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setFullscreen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const handleCopy = () => {
    void writeClipboard(html).then((ok) => {
      if (!ok) return;
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const handleExpand = () => {
    onExpandRequested?.();
    setCollapsed(false);
  };

  const displayTitle = title?.trim() || t('md.artifact.title');

  return (
    <div
      ref={hostRef}
      className={`ta-artifact-card${collapsed ? ' ta-collapsed' : ''}`}
      data-testid="ta-artifact-card"
      data-guest-gated={!isSameAccountSender ? 'true' : 'false'}
    >
      <div className="ta-md-block-head ta-artifact-head">
        <div className="ta-artifact-head-main">
          <span className="ta-md-block-lang">{displayTitle}</span>
          {meta && <span className="ta-artifact-meta">{meta}</span>}
          {!isSameAccountSender && (
            <span className="ta-artifact-sandbox-badge">{t('md.artifact.guestBadge')}</span>
          )}
        </div>
        <div className="ta-md-block-actions">
          {!collapsed && (
            <>
              <button
                type="button"
                className={`ta-md-block-btn${showSource ? ' ta-active' : ''}`}
                data-testid="ta-artifact-source-btn"
                onClick={() => setShowSource((v) => !v)}
              >
                {showSource ? t('md.viewPreview') : t('md.viewSource')}
              </button>
              <button
                type="button"
                className="ta-md-block-btn"
                onClick={handleCopy}
              >
                {copied ? t('common.copied') : t('common.copy')}
              </button>
              {!showSource && html.length > 0 && (
                <button
                  type="button"
                  className="ta-md-block-btn"
                  data-testid="ta-artifact-fullscreen-btn"
                  onClick={() => setFullscreen(true)}
                >
                  {t('md.fullscreen')}
                </button>
              )}
            </>
          )}
          {downloadUrl && downloadName && (
            <a
              className="ta-md-block-btn ta-md-block-link"
              href={downloadUrl}
              download={downloadName}
            >
              {t('msg.downloadFile')}
            </a>
          )}
          <button
            type="button"
            className="ta-md-block-btn"
            data-testid="ta-artifact-toggle-btn"
            onClick={() => (collapsed ? handleExpand() : setCollapsed(true))}
          >
            {collapsed ? t('md.artifact.expand') : t('md.collapse')}
          </button>
        </div>
      </div>

      {collapsed ? (
        <div className="ta-artifact-gate" data-testid="ta-artifact-guest-gate">
          <span className="ta-artifact-gate-note">
            {isSameAccountSender ? t('md.artifact.collapsedHint') : t('md.artifact.guestNotice')}
          </span>
          <button
            type="button"
            className="ta-uicard-action-btn ta-tone-secondary"
            data-testid="ta-artifact-expand-btn"
            onClick={handleExpand}
          >
            {t('md.artifact.expand')}
          </button>
        </div>
      ) : showSource ? (
        <div className="ta-md-block-source">
          <FenceCodeBlock
            lang="html"
            code={html}
            streaming={false}
            labels={markdownLabels.code}
          />
        </div>
      ) : poolMounted ? (
        <div className="ta-artifact-stage">
          <iframe
            ref={iframeRef}
            className="ta-artifact-iframe"
            data-testid="ta-artifact-iframe"
            title={displayTitle}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            srcDoc={srcdoc}
            style={{ height: `${frameHeight}px` }}
            referrerPolicy="no-referrer"
            onLoad={() => {
              const target = iframeRef.current?.contentWindow;
              if (!target) return;
              try {
                target.postMessage(
                  {
                    type: ARTIFACT_THEME_MSG_TYPE,
                    token,
                    theme: themeTokens.colorScheme,
                    tokensCss: buildThemeTokensCss(themeTokens),
                  },
                  '*',
                );
              } catch {
                // ignore
              }
            }}
          />
        </div>
      ) : (
        <div
          className="ta-artifact-placeholder"
          data-testid="ta-artifact-placeholder"
          style={{ height: `${frameHeight}px` }}
        >
          <span>{t('md.artifact.suspended')}</span>
        </div>
      )}

      {fullscreen && (
        <div
          className="ta-lightbox-backdrop"
          data-testid="ta-artifact-fullscreen-modal"
          role="dialog"
          aria-modal="true"
          aria-label={displayTitle}
          onClick={() => setFullscreen(false)}
        >
          <div className="ta-artifact-modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="ta-md-block-head ta-artifact-modal-head">
              <span className="ta-md-block-lang">{displayTitle}</span>
              <div className="ta-md-block-actions">
                <button
                  type="button"
                  className="ta-icon-btn"
                  aria-label={t('common.close')}
                  onClick={() => setFullscreen(false)}
                >
                  <IconCloseOutlineRegular size={15} />
                </button>
              </div>
            </div>
            <iframe
              ref={modalIframeRef}
              className="ta-artifact-modal-iframe"
              title={`${displayTitle} (fullscreen)`}
              sandbox={ARTIFACT_IFRAME_SANDBOX}
              srcDoc={modalSrcdoc}
              referrerPolicy="no-referrer"
            />
          </div>
        </div>
      )}
    </div>
  );
}
