import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  FenceCodeBlock,
  FenceMathBlock,
  MarkdownDelegateProvider,
  MarkdownText,
  useMarkdownDelegate,
  writeClipboard,
  type MarkdownDelegateFenceInfo,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { RoomMember, UiCardSubmissionRecord } from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { tailAgentFenceRegistry } from '../markdown/default-registry.tsx';
import type { FenceRenderContext, SvgLightboxPayload } from '../markdown/fence-registry.ts';
import { extractMessageMentions } from '../markdown/mentions.ts';
import {
  extractTableDataFromElement,
  tableDataToCsv,
  tableDataToMarkdown,
} from '../markdown/table-export.ts';

type TranslateFn = (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;

interface MessageBodyProps {
  readonly content: string;
  readonly messageId: string;
  readonly roomId: string;
  readonly senderHandle: string;
  readonly isSameAccountSender: boolean;
  readonly members: readonly RoomMember[];
  readonly uiCardSubmissions?: readonly UiCardSubmissionRecord[];
  readonly markdownLabels: MarkdownLabels;
  readonly streaming?: boolean;
  readonly t: TranslateFn;
  readonly onMentionClick: (handle: string) => void;
  readonly onSendReply?: (content: string) => Promise<void>;
  readonly onSubmitUiCard?: (input: {
    readonly roomId: string;
    readonly messageId: string;
    readonly cardIndex: number;
    readonly summary: string;
    readonly payloadJson?: string;
  }) => Promise<unknown>;
  readonly onDirectPlanAction?: (input: {
    readonly action: 'execute' | 'cancel';
    readonly planId: string;
    readonly roomId: string;
  }) => Promise<{ readonly summary: string }>;
  readonly onCopied?: () => void;
  readonly onOpenSvgLightbox?: (payload: SvgLightboxPayload) => void;
}

export const MessageBody = memo(function MessageBody({
  content,
  messageId,
  roomId,
  senderHandle,
  isSameAccountSender,
  members,
  uiCardSubmissions,
  markdownLabels,
  streaming = false,
  t,
  onMentionClick,
  onSendReply,
  onSubmitUiCard,
  onDirectPlanAction,
  onCopied,
  onOpenSvgLightbox,
}: MessageBodyProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const parentDelegate = useMarkdownDelegate();

  const { allMentions, bodyText } = useMemo(
    () => extractMessageMentions(content, members),
    [content, members],
  );

  const fenceCtx = useMemo<FenceRenderContext>(
    () => ({
      messageId,
      roomId,
      senderHandle,
      isSameAccountSender,
      members,
      ...(uiCardSubmissions ? { uiCardSubmissions } : {}),
      markdownLabels,
      t,
      ...(onSendReply ? { onSendReply } : {}),
      ...(onSubmitUiCard ? { onSubmitUiCard } : {}),
      ...(onDirectPlanAction ? { onDirectPlanAction } : {}),
      ...(onCopied ? { onCopied } : {}),
      ...(onOpenSvgLightbox ? { onOpenSvgLightbox } : {}),
    }),
    [
      messageId,
      roomId,
      senderHandle,
      isSameAccountSender,
      members,
      uiCardSubmissions,
      markdownLabels,
      t,
      onSendReply,
      onSubmitUiCard,
      onDirectPlanAction,
      onCopied,
      onOpenSvgLightbox,
    ],
  );

  const renderCode = useCallback(
    (fence: MarkdownDelegateFenceInfo) =>
      tailAgentFenceRegistry.resolve(fence, fenceCtx, {
        passthrough: parentDelegate.renderCode,
        fallback: (normalized) => {
          if (!normalized.streaming && normalized.lang === 'math') {
            return <FenceMathBlock code={normalized.code} />;
          }
          if (normalized.lang === 'diff' || normalized.lang === 'patch') {
            return (
              <FenceCodeBlock
                lang={normalized.lang}
                code={normalized.code}
                streaming={normalized.streaming}
                labels={markdownLabels.code}
                diff
              />
            );
          }
          return (
            <FenceCodeBlock
              lang={normalized.lang}
              code={normalized.code}
              streaming={normalized.streaming}
              labels={markdownLabels.code}
            />
          );
        },
      }),
    [fenceCtx, parentDelegate.renderCode, markdownLabels.code],
  );

  // Enhance GFM tables rendered by MarkdownText with quiet Copy CSV / Copy Markdown actions
  // without reparenting React-owned nodes (cleanly removed on cleanup).
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const injected: HTMLElement[] = [];
    const enhancedWrappers: HTMLElement[] = [];
    const timers: number[] = [];

    const tables = Array.from(root.querySelectorAll('table')).filter(
      (tbl) => !tbl.closest('.ta-data-table-scroll, .ta-uicard, .ta-artifact-card'),
    );

    const csvLabel = t('md.copyCsv');
    const mdLabel = t('md.copyMarkdown');
    const copiedLabel = t('common.copied');

    for (const tableEl of tables) {
      const scrollHost = tableEl.parentElement;
      if (!scrollHost) continue;
      scrollHost.classList.add('ta-md-table-scroll');
      enhancedWrappers.push(scrollHost);

      const bar = document.createElement('div');
      bar.className = 'ta-md-table-toolbar';
      bar.setAttribute('data-testid', 'ta-md-table-toolbar');

      const makeBtn = (label: string, testId: string, format: 'csv' | 'md') => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ta-md-table-btn';
        btn.setAttribute('data-testid', testId);
        btn.textContent = label;
        btn.addEventListener('click', () => {
          const data = extractTableDataFromElement(tableEl);
          const payload = format === 'csv' ? tableDataToCsv(data) : tableDataToMarkdown(data);
          void writeClipboard(payload).then((ok) => {
            if (!ok) return;
            btn.textContent = copiedLabel;
            onCopied?.();
            const timer = window.setTimeout(() => {
              btn.textContent = label;
            }, 1400);
            timers.push(timer);
          });
        });
        return btn;
      };

      bar.appendChild(makeBtn(csvLabel, 'ta-table-copy-csv', 'csv'));
      bar.appendChild(makeBtn(mdLabel, 'ta-table-copy-md', 'md'));
      scrollHost.insertBefore(bar, tableEl);
      injected.push(bar);
    }

    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      for (const node of injected) node.remove();
      for (const wrap of enhancedWrappers) wrap.classList.remove('ta-md-table-scroll');
    };
  }, [bodyText, t, onCopied]);

  return (
    <div ref={rootRef} className="ta-msg-body ta-md-root" data-testid="ta-msg-body">
      {allMentions.length > 0 && (
        <div className="ta-md-mentions-row" data-testid="ta-md-mentions-row">
          {allMentions.map((m) => (
            <button
              key={m.memberId}
              type="button"
              className={`ta-mention${m.kind === 'agent' ? ' ta-mention-agent' : ''}`}
              onClick={() => onMentionClick(m.handle)}
            >
              @{m.handle}
            </button>
          ))}
        </div>
      )}
      {bodyText.trim().length > 0 && (
        <MarkdownDelegateProvider
          openExternalLink={parentDelegate.openExternalLink}
          openFile={parentDelegate.openFile}
          fileImages={parentDelegate.fileImages}
          getTriggerProps={parentDelegate.getTriggerProps}
          renderCode={renderCode}
        >
          <MarkdownText
            text={bodyText}
            streaming={streaming}
            omitHtml
            labels={markdownLabels}
          />
        </MarkdownDelegateProvider>
      )}
    </div>
  );
});
