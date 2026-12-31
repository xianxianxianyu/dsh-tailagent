import { FenceCodeBlock } from '@deepseek-ai/dsh-client-ui-primitives/client';
import {
  FenceRegistry,
  shouldRenderHtmlFenceAsArtifact,
  type FenceInfo,
  type FenceRenderContext,
} from './fence-registry.ts';
import { JsonFenceBlock, MermaidFenceBlock, SvgFenceBlock } from './Layer1Blocks.tsx';
import { SandboxedArtifactFrame } from './SandboxedArtifactFrame.tsx';
import { parseUiCard } from './ui-card.ts';
import { UiCardBlock } from './UiCardBlock.tsx';

function hashFenceKey(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function renderUiCardFence(fence: FenceInfo, ctx: FenceRenderContext) {
  if (fence.streaming) return null;
  const spec = parseUiCard(fence.code);
  if (!spec) return null;
  const cardIndex = hashFenceKey(fence.code.replace(/\r?\n$/, ''));
  const serverSubmission = ctx.uiCardSubmissions?.find(
    (s) => s.cardKey === `${ctx.messageId}:${cardIndex}` || (s.messageId === ctx.messageId && s.cardIndex === cardIndex),
  ) ?? null;
  return (
    <UiCardBlock
      card={spec}
      roomId={ctx.roomId}
      messageId={ctx.messageId}
      cardIndex={cardIndex}
      senderHandle={ctx.senderHandle}
      members={ctx.members}
      serverSubmission={serverSubmission}
      t={ctx.t}
      {...(ctx.onSendReply ? { onSendReply: ctx.onSendReply } : {})}
      {...(ctx.onSubmitUiCard ? { onSubmitUiCard: ctx.onSubmitUiCard } : {})}
      {...(ctx.onDirectPlanAction ? { onDirectPlanAction: ctx.onDirectPlanAction } : {})}
    />
  );
}

function renderHtmlArtifactFence(fence: FenceInfo, ctx: FenceRenderContext) {
  if (!shouldRenderHtmlFenceAsArtifact(fence)) return null;
  if (fence.streaming) {
    return (
      <div className="ta-md-block-card ta-artifact-streaming" data-testid="ta-artifact-streaming">
        <div className="ta-md-block-head">
          <span className="ta-md-block-lang">{ctx.t('md.artifact.streaming')}</span>
        </div>
        <div className="ta-md-block-source">
          <FenceCodeBlock
            lang="html"
            code={fence.code}
            streaming={true}
            labels={ctx.markdownLabels.code}
          />
        </div>
      </div>
    );
  }
  const titleMatch = /(?:title\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+)))/i.exec(fence.meta ?? '');
  const title = titleMatch?.[1] ?? titleMatch?.[2] ?? titleMatch?.[3];
  return (
    <SandboxedArtifactFrame
      html={fence.code}
      {...(title ? { title } : {})}
      isSameAccountSender={ctx.isSameAccountSender}
      markdownLabels={ctx.markdownLabels}
      t={ctx.t}
      {...(ctx.onCopied ? { onCopied: ctx.onCopied } : {})}
    />
  );
}

function renderSvgFence(fence: FenceInfo, ctx: FenceRenderContext) {
  return (
    <SvgFenceBlock
      code={fence.code}
      streaming={fence.streaming}
      markdownLabels={ctx.markdownLabels}
      t={ctx.t}
      {...(ctx.onCopied ? { onCopied: ctx.onCopied } : {})}
      {...(ctx.onOpenSvgLightbox ? { onOpenSvgLightbox: ctx.onOpenSvgLightbox } : {})}
    />
  );
}

function renderMermaidFence(fence: FenceInfo, ctx: FenceRenderContext) {
  return (
    <MermaidFenceBlock
      code={fence.code}
      streaming={fence.streaming}
      markdownLabels={ctx.markdownLabels}
      t={ctx.t}
      {...(ctx.onCopied ? { onCopied: ctx.onCopied } : {})}
    />
  );
}

function renderJsonFence(fence: FenceInfo, ctx: FenceRenderContext) {
  return (
    <JsonFenceBlock
      lang={fence.lang}
      code={fence.code}
      streaming={fence.streaming}
      markdownLabels={ctx.markdownLabels}
      t={ctx.t}
      {...(ctx.onCopied ? { onCopied: ctx.onCopied } : {})}
    />
  );
}

export function createTailAgentFenceRegistry(): FenceRegistry {
  return new FenceRegistry()
    .register(['ui-card', 'tailagent-card'], renderUiCardFence)
    .register(['html-artifact', 'tailagent-html', 'html'], renderHtmlArtifactFence)
    .register('svg', renderSvgFence)
    .register('mermaid', renderMermaidFence)
    .register(['json', 'data-table'], renderJsonFence);
}

export const tailAgentFenceRegistry = createTailAgentFenceRegistry();
