import { useId, useMemo, useState } from 'react';
import {
  FenceCodeBlock,
  JsonTree,
  writeClipboard,
  type JsonTreeLabels,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import {
  layoutMermaidFlowchart,
  parseMermaidFlowchart,
  roundedDiamondPath,
} from '../../shared/playbook-mermaid.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import type { SvgLightboxPayload } from './fence-registry.ts';
import { sanitizeSvg } from './sanitize-svg.ts';
import { parseTabularJson, tableDataToCsv, tableDataToMarkdown } from './table-export.ts';

type TranslateFn = (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;

function useTransientCopied(onCopied?: () => void) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copy = (key: string, text: string) => {
    void writeClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedKey(key);
      onCopied?.();
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    });
  };
  return { copiedKey, copy };
}

export function SvgFenceBlock({
  code,
  streaming,
  markdownLabels,
  t,
  onCopied,
  onOpenSvgLightbox,
}: {
  readonly code: string;
  readonly streaming: boolean;
  readonly markdownLabels: MarkdownLabels;
  readonly t: TranslateFn;
  readonly onCopied?: () => void;
  readonly onOpenSvgLightbox?: (payload: SvgLightboxPayload) => void;
}) {
  const [showSource, setShowSource] = useState(false);
  const { copiedKey, copy } = useTransientCopied(onCopied);

  const sanitized = useMemo(() => (streaming ? null : sanitizeSvg(code)), [code, streaming]);

  if (streaming || !sanitized) {
    return (
      <FenceCodeBlock
        lang="svg"
        code={code}
        streaming={streaming}
        labels={markdownLabels.code}
      />
    );
  }

  return (
    <div className="ta-md-block-card ta-svg-block" data-testid="ta-svg-block">
      <div className="ta-md-block-head">
        <span className="ta-md-block-lang">SVG</span>
        <div className="ta-md-block-actions">
          <button
            type="button"
            className={`ta-md-block-btn${showSource ? ' ta-active' : ''}`}
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? t('md.viewPreview') : t('md.viewSource')}
          </button>
          {onOpenSvgLightbox && !showSource && (
            <button
              type="button"
              className="ta-md-block-btn"
              onClick={() => onOpenSvgLightbox({ svgMarkup: sanitized, title: 'SVG' })}
            >
              {t('md.zoom')}
            </button>
          )}
          <button
            type="button"
            className="ta-md-block-btn"
            onClick={() => copy('svg', code)}
          >
            {copiedKey === 'svg' ? t('common.copied') : t('common.copy')}
          </button>
        </div>
      </div>
      {showSource ? (
        <div className="ta-md-block-source">
          <FenceCodeBlock
            lang="svg"
            code={code}
            streaming={false}
            labels={markdownLabels.code}
          />
        </div>
      ) : (
        <div
          className={`ta-svg-stage${onOpenSvgLightbox ? ' ta-zoomable' : ''}`}
          role={onOpenSvgLightbox ? 'button' : undefined}
          tabIndex={onOpenSvgLightbox ? 0 : undefined}
          aria-label={onOpenSvgLightbox ? t('md.zoom') : undefined}
          onClick={onOpenSvgLightbox ? () => onOpenSvgLightbox({ svgMarkup: sanitized, title: 'SVG' }) : undefined}
          onKeyDown={
            onOpenSvgLightbox
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenSvgLightbox({ svgMarkup: sanitized, title: 'SVG' });
                  }
                }
              : undefined
          }
          dangerouslySetInnerHTML={{ __html: sanitized }}
        />
      )}
    </div>
  );
}

export function MermaidFenceBlock({
  code,
  streaming,
  markdownLabels,
  t,
  onCopied,
}: {
  readonly code: string;
  readonly streaming: boolean;
  readonly markdownLabels: MarkdownLabels;
  readonly t: TranslateFn;
  readonly onCopied?: () => void;
}) {
  const rawUid = useId();
  const uid = useMemo(() => rawUid.replace(/[^a-zA-Z0-9_-]/g, ''), [rawUid]);
  const [showSource, setShowSource] = useState(false);
  const { copiedKey, copy } = useTransientCopied(onCopied);

  const layout = useMemo(() => {
    if (streaming) return null;
    try {
      const parsed = parseMermaidFlowchart(code);
      if (parsed.nodes.length === 0) return null;
      return layoutMermaidFlowchart(parsed);
    } catch {
      return null;
    }
  }, [code, streaming]);

  if (streaming) {
    return (
      <FenceCodeBlock
        lang="mermaid"
        code={code}
        streaming={streaming}
        labels={markdownLabels.code}
      />
    );
  }

  if (!layout) {
    return (
      <div className="ta-md-block-card ta-mermaid-fallback" data-testid="ta-mermaid-block">
        <div className="ta-md-block-head">
          <span className="ta-md-block-lang">Mermaid</span>
          <div className="ta-md-block-actions">
            <button
              type="button"
              className="ta-md-block-btn"
              onClick={() => copy('mermaid', code)}
            >
              {copiedKey === 'mermaid' ? t('common.copied') : t('common.copy')}
            </button>
          </div>
        </div>
        <div className="ta-md-block-source">
          <FenceCodeBlock
            lang="mermaid"
            code={code}
            streaming={false}
            labels={markdownLabels.code}
          />
        </div>
      </div>
    );
  }

  const solidMarkerId = `ta-mmd-solid-${uid}`;
  const dashedMarkerId = `ta-mmd-dashed-${uid}`;

  return (
    <div className="ta-md-block-card ta-mermaid-block" data-testid="ta-mermaid-block">
      <div className="ta-md-block-head">
        <span className="ta-md-block-lang">Mermaid</span>
        <div className="ta-md-block-actions">
          <button
            type="button"
            className={`ta-md-block-btn${showSource ? ' ta-active' : ''}`}
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? t('md.viewDiagram') : t('md.viewSource')}
          </button>
          <button
            type="button"
            className="ta-md-block-btn"
            onClick={() => copy('mermaid', code)}
          >
            {copiedKey === 'mermaid' ? t('common.copied') : t('common.copy')}
          </button>
        </div>
      </div>
      {showSource ? (
        <div className="ta-md-block-source">
          <FenceCodeBlock
            lang="mermaid"
            code={code}
            streaming={false}
            labels={markdownLabels.code}
          />
        </div>
      ) : (
        <div className="ta-mermaid-viewport">
          <svg
            className="ta-mermaid-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            role="img"
            aria-label="Mermaid flowchart"
          >
            <defs>
              <marker
                id={solidMarkerId}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="ta-pb-arrow-fill-solid" />
              </marker>
              <marker
                id={dashedMarkerId}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="ta-pb-arrow-fill-dashed" />
              </marker>
            </defs>

            {layout.subgraphs.map((sg) => (
              <g key={sg.id} className="ta-pb-subgraph">
                <rect x={sg.x} y={sg.y} width={sg.w} height={sg.h} rx={10} className="ta-pb-subgraph-box" />
                <text x={sg.x + 12} y={sg.y + 18} fontSize={10.5} className="ta-pb-subgraph-title">
                  {sg.title}
                </text>
              </g>
            ))}

            {layout.edges.map((edge) => (
              <g key={edge.id} className="ta-pb-edge-group">
                <path
                  d={edge.pathD}
                  fill="none"
                  className={edge.style === 'dashed' || edge.isBackEdge ? 'ta-pb-edge-dashed' : 'ta-pb-edge-solid'}
                  markerEnd={
                    edge.style === 'dashed' || edge.isBackEdge
                      ? `url(#${dashedMarkerId})`
                      : `url(#${solidMarkerId})`
                  }
                />
                {edge.labelPos && (
                  <g className="ta-pb-edge-label">
                    <rect
                      x={edge.labelPos.x}
                      y={edge.labelPos.y}
                      width={edge.labelPos.w}
                      height={edge.labelPos.h}
                      rx={6}
                      className={edge.style === 'dashed' || edge.isBackEdge ? 'ta-pb-edge-pill-dashed' : 'ta-pb-edge-pill'}
                    />
                    {edge.labelPos.lines.map((line, i) => (
                      <text
                        key={i}
                        x={edge.labelPos!.x + edge.labelPos!.w / 2}
                        y={edge.labelPos!.y + 14 + i * 14}
                        textAnchor="middle"
                        fontSize={10.5}
                        className="ta-pb-edge-text"
                      >
                        {line}
                      </text>
                    ))}
                  </g>
                )}
              </g>
            ))}

            {layout.nodes.map((node) => {
              const startY = node.cy - ((node.lines.length - 1) * node.lineHeight) / 2;
              return (
                <g key={node.id} className={`ta-pb-node ta-pb-node-${node.kind}`}>
                  {node.kind === 'decision' ? (
                    <path
                      d={roundedDiamondPath(node.cx, node.cy, node.w, node.h)}
                      className="ta-pb-node-shape ta-pb-shape-decision"
                    />
                  ) : (
                    <>
                      <rect
                        x={node.x}
                        y={node.y}
                        width={node.w}
                        height={node.h}
                        rx={node.kind === 'subroutine' ? 10 : 8}
                        className={`ta-pb-node-shape ${node.kind === 'subroutine' ? 'ta-pb-shape-subroutine' : 'ta-pb-shape-step'}`}
                      />
                      {node.kind === 'subroutine' && (
                        <>
                          <line x1={node.x + 8} y1={node.y + 4} x2={node.x + 8} y2={node.y + node.h - 4} className="ta-pb-sub-bar" />
                          <line x1={node.x + node.w - 8} y1={node.y + 4} x2={node.x + node.w - 8} y2={node.y + node.h - 4} className="ta-pb-sub-bar" />
                        </>
                      )}
                    </>
                  )}
                  {node.lines.map((line, i) => (
                    <text
                      key={i}
                      x={node.cx}
                      y={startY + i * node.lineHeight}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={node.fontSize}
                      className="ta-pb-node-text"
                    >
                      {line}
                    </text>
                  ))}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

export function JsonFenceBlock({
  lang,
  code,
  streaming,
  markdownLabels,
  t,
  onCopied,
}: {
  readonly lang: string;
  readonly code: string;
  readonly streaming: boolean;
  readonly markdownLabels: MarkdownLabels;
  readonly t: TranslateFn;
  readonly onCopied?: () => void;
}) {
  const parsed = useMemo(() => {
    if (streaming) return null;
    try {
      const val: unknown = JSON.parse(code);
      if (val !== null && typeof val === 'object') {
        return val as object | unknown[];
      }
      return null;
    } catch {
      return null;
    }
  }, [code, streaming]);

  const tabular = useMemo(() => (parsed ? parseTabularJson(parsed) : null), [parsed]);
  const defaultMode: 'tree' | 'table' | 'code' =
    lang === 'data-table' && tabular ? 'table' : 'tree';
  const [mode, setMode] = useState<'tree' | 'table' | 'code'>(defaultMode);
  const { copiedKey, copy } = useTransientCopied(onCopied);

  const treeLabels = useMemo<JsonTreeLabels>(
    () => ({
      copyValue: t('md.json.copyValue'),
      copyJson: t('md.json.copyJson'),
      copyPath: t('md.json.copyPath'),
      copyPrettyJson: t('md.json.copyPretty'),
      copyCompactJson: t('md.json.copyCompact'),
      copied: t('common.copied'),
      copyFailed: t('md.copyFailed'),
      collapseNode: t('md.collapse'),
      expandNode: t('md.expand'),
      copyButtonTitle: (action) => action,
    }),
    [t],
  );

  if (streaming || !parsed) {
    return (
      <FenceCodeBlock
        lang={lang === 'data-table' ? 'json' : lang}
        code={code}
        streaming={streaming}
        labels={markdownLabels.code}
      />
    );
  }

  const effectiveMode = mode === 'table' && !tabular ? 'tree' : mode;

  return (
    <div className="ta-md-block-card ta-json-block" data-testid="ta-json-block">
      <div className="ta-md-block-head">
        <span className="ta-md-block-lang">{lang === 'data-table' ? 'DATA' : 'JSON'}</span>
        <div className="ta-md-block-actions">
          {tabular && (
            <button
              type="button"
              className={`ta-md-block-btn${effectiveMode === 'table' ? ' ta-active' : ''}`}
              onClick={() => setMode('table')}
            >
              {t('md.viewTable')}
            </button>
          )}
          <button
            type="button"
            className={`ta-md-block-btn${effectiveMode === 'tree' ? ' ta-active' : ''}`}
            onClick={() => setMode('tree')}
          >
            {t('md.viewTree')}
          </button>
          <button
            type="button"
            className={`ta-md-block-btn${effectiveMode === 'code' ? ' ta-active' : ''}`}
            onClick={() => setMode('code')}
          >
            {t('md.viewCode')}
          </button>
          {effectiveMode === 'table' && tabular ? (
            <>
              <button
                type="button"
                className="ta-md-block-btn"
                onClick={() => copy('csv', tableDataToCsv({ headers: tabular.columns, rows: tabular.rows }))}
              >
                {copiedKey === 'csv' ? t('common.copied') : t('md.copyCsv')}
              </button>
              <button
                type="button"
                className="ta-md-block-btn"
                onClick={() => copy('md', tableDataToMarkdown({ headers: tabular.columns, rows: tabular.rows }))}
              >
                {copiedKey === 'md' ? t('common.copied') : t('md.copyMarkdown')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ta-md-block-btn"
              onClick={() => copy('json', code)}
            >
              {copiedKey === 'json' ? t('common.copied') : t('common.copy')}
            </button>
          )}
        </div>
      </div>

      {effectiveMode === 'table' && tabular ? (
        <div className="ta-md-table-scroll ta-data-table-scroll">
          <table className="ta-data-table">
            <thead>
              <tr>
                {tabular.columns.map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tabular.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : effectiveMode === 'code' ? (
        <div className="ta-md-block-source">
          <FenceCodeBlock
            lang="json"
            code={code}
            streaming={false}
            labels={markdownLabels.code}
          />
        </div>
      ) : (
        <div className="ta-json-tree-wrap">
          <JsonTree
            data={parsed}
            label="JSON"
            expandTopLevel
            copyable
            labels={treeLabels}
          />
        </div>
      )}
    </div>
  );
}
