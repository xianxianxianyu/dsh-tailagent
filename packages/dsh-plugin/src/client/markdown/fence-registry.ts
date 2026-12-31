import type { ReactNode } from 'react';
import type {
  MarkdownDelegateFenceInfo,
  MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { RoomMember, UiCardSubmissionRecord } from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';

export type FenceInfo = MarkdownDelegateFenceInfo;

export interface SvgLightboxPayload {
  readonly svgMarkup: string;
  readonly title: string;
}

export interface FenceRenderContext {
  readonly messageId: string;
  readonly roomId: string;
  readonly senderHandle: string;
  readonly isSameAccountSender: boolean;
  readonly members: readonly RoomMember[];
  readonly uiCardSubmissions?: readonly UiCardSubmissionRecord[];
  readonly markdownLabels: MarkdownLabels;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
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

export type FenceRenderer = (fence: FenceInfo, ctx: FenceRenderContext) => ReactNode | null | undefined;

export interface FenceResolveOptions {
  readonly passthrough?: ((fence: FenceInfo) => ReactNode | null | undefined) | undefined;
  readonly fallback: (fence: FenceInfo) => ReactNode;
}

const ARTIFACT_META_RE = /(?:^|[\s,;])(?:artifact|preview)(?:$|[\s,;=:])/i;

export function normalizeFenceLang(lang: string): string {
  return lang.trim().toLowerCase();
}

export function shouldRenderHtmlFenceAsArtifact(fence: FenceInfo): boolean {
  const lang = normalizeFenceLang(fence.lang);
  if (lang === 'html-artifact' || lang === 'tailagent-html') return true;
  if (lang === 'html' && fence.meta && ARTIFACT_META_RE.test(fence.meta)) return true;
  return false;
}

/**
 * Thin, extensible Map-based registry for TailAgent custom Markdown fence renderers.
 * Resolution order:
 *   1. TailAgent FenceRegistry renderer (returning non-nullish ReactNode)
 *   2. DSH native slot / enclosing MarkdownDelegate passthrough (if provided & non-nullish)
 *   3. Clean fallback to DSH native FenceMathBlock / FenceCodeBlock
 */
export class FenceRegistry {
  private readonly renderers = new Map<string, FenceRenderer>();

  register(langs: string | readonly string[], renderer: FenceRenderer): this {
    const list = typeof langs === 'string' ? [langs] : langs;
    for (const raw of list) {
      const key = normalizeFenceLang(raw);
      if (key) this.renderers.set(key, renderer);
    }
    return this;
  }

  unregister(lang: string): boolean {
    return this.renderers.delete(normalizeFenceLang(lang));
  }

  get(lang: string): FenceRenderer | undefined {
    return this.renderers.get(normalizeFenceLang(lang));
  }

  has(lang: string): boolean {
    return this.renderers.has(normalizeFenceLang(lang));
  }

  keys(): string[] {
    return [...this.renderers.keys()];
  }

  resolve(
    fence: FenceInfo,
    ctx: FenceRenderContext,
    options: FenceResolveOptions,
  ): ReactNode {
    const normalized: FenceInfo = {
      ...fence,
      lang: normalizeFenceLang(fence.lang),
    };

    const renderer = this.renderers.get(normalized.lang);
    if (renderer) {
      try {
        const rendered = renderer(normalized, ctx);
        if (rendered !== null && rendered !== undefined) {
          return rendered;
        }
      } catch {
        // Fall through cleanly so a custom fence bug can never crash the chat feed.
      }
    }

    if (options.passthrough) {
      try {
        const delegated = options.passthrough(normalized);
        if (delegated !== null && delegated !== undefined) {
          return delegated;
        }
      } catch {
        // Fall through cleanly to native code block fallback.
      }
    }

    return options.fallback(normalized);
  }
}
