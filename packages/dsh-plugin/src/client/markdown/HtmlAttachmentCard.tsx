import { useEffect, useState } from 'react';
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { RoomAttachment } from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { formatBytes } from '../utils.ts';
import {
  ARTIFACT_MAX_HTML_BYTES,
  shouldDefaultCollapseArtifact,
} from './sandbox-artifact.ts';
import { SandboxedArtifactFrame } from './SandboxedArtifactFrame.tsx';

type TranslateFn = (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;

interface HtmlAttachmentCardProps {
  readonly att: RoomAttachment;
  readonly mediaUrl: string;
  readonly dlUrl: string;
  readonly isSameAccountSender: boolean;
  readonly markdownLabels: MarkdownLabels;
  readonly t: TranslateFn;
  readonly onCopied?: () => void;
  readonly fallback: React.ReactNode;
}

export function HtmlAttachmentCard({
  att,
  mediaUrl,
  dlUrl,
  isSameAccountSender,
  markdownLabels,
  t,
  onCopied,
  fallback,
}: HtmlAttachmentCardProps) {
  const oversized = att.sizeBytes > ARTIFACT_MAX_HTML_BYTES;
  const [allowFetch, setAllowFetch] = useState(
    () => !oversized && !shouldDefaultCollapseArtifact({ isSameAccountSender }),
  );
  const [htmlText, setHtmlText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!allowFetch || oversized) return;
    const ac = new AbortController();
    let alive = true;
    void fetch(mediaUrl, { signal: ac.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (!alive) return;
        if (text.length > ARTIFACT_MAX_HTML_BYTES) {
          setFailed(true);
          return;
        }
        setHtmlText(text);
      })
      .catch((err) => {
        if (!alive || ac.signal.aborted) return;
        void err;
        setFailed(true);
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [allowFetch, mediaUrl, oversized]);

  if (oversized || failed) {
    return <>{fallback}</>;
  }

  return (
    <div
      className="ta-att-html-card"
      data-testid={`ta-att-html-${att.sha256.slice(0, 8)}`}
    >
      <SandboxedArtifactFrame
        html={htmlText ?? ''}
        title={att.name}
        meta={formatBytes(att.sizeBytes)}
        isSameAccountSender={isSameAccountSender}
        markdownLabels={markdownLabels}
        t={t}
        downloadUrl={dlUrl}
        downloadName={att.name}
        {...(onCopied ? { onCopied } : {})}
        onExpandRequested={() => setAllowFetch(true)}
      />
    </div>
  );
}
