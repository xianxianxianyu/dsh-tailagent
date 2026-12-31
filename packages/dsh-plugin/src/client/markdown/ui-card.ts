import type { RoomMember } from '../../shared/api.ts';

export interface UiCardBase {
  readonly title: string;
  readonly subtitle?: string;
  readonly description?: string;
  readonly targetPeer?: string;
  readonly submitLabel?: string;
}

export interface UiCardSelectItem {
  readonly id: string;
  readonly label: string;
  readonly meta?: string;
  readonly description?: string;
  readonly checked?: boolean;
}

export interface UiCardSelectSpec extends UiCardBase {
  readonly kind: 'select';
  readonly multiple: boolean;
  readonly items: readonly [UiCardSelectItem, ...UiCardSelectItem[]];
}

export type UiCardConfirmTone = 'primary' | 'secondary' | 'danger';

export interface UiCardConfirmAction {
  readonly id: string;
  readonly label: string;
  readonly tone: UiCardConfirmTone;
}

export interface UiCardConfirmSpec extends UiCardBase {
  readonly kind: 'confirm';
  readonly actions: readonly [UiCardConfirmAction, ...UiCardConfirmAction[]];
}

export interface UiCardKvRow {
  readonly key: string;
  readonly value: string;
  readonly mono?: boolean;
}

export interface UiCardKvSpec extends UiCardBase {
  readonly kind: 'kv';
  readonly rows: readonly [UiCardKvRow, ...UiCardKvRow[]];
}

export interface UiCardFormOption {
  readonly value: string;
  readonly label: string;
}

export type UiCardFormField =
  | {
      readonly id: string;
      readonly label: string;
      readonly type: 'text';
      readonly placeholder?: string;
      readonly defaultValue?: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly type: 'select';
      readonly options: readonly [UiCardFormOption, ...UiCardFormOption[]];
      readonly defaultValue?: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly type: 'checkbox';
      readonly defaultValue?: boolean;
    };

export interface UiCardFormSpec extends UiCardBase {
  readonly kind: 'form';
  readonly fields: readonly [UiCardFormField, ...UiCardFormField[]];
}

export type UiCardSpec =
  | UiCardSelectSpec
  | UiCardConfirmSpec
  | UiCardKvSpec
  | UiCardFormSpec;

const HANDLE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readTrimmedString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function readOptionalTargetPeer(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim().replace(/^@+/, '');
  return HANDLE_RE.test(clean) ? clean : undefined;
}

function parseSelectItems(raw: unknown): readonly [UiCardSelectItem, ...UiCardSelectItem[]] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 60) return null;
  const items: UiCardSelectItem[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const id = readTrimmedString(entry.id, 80);
    const label = readTrimmedString(entry.label, 200);
    if (!id || !label || seenIds.has(id)) return null;
    seenIds.add(id);
    const meta = readTrimmedString(entry.meta, 120);
    const description = readTrimmedString(entry.description, 280);
    const checked = typeof entry.checked === 'boolean' ? entry.checked : undefined;
    items.push({
      id,
      label,
      ...(meta !== undefined ? { meta } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(checked !== undefined ? { checked } : {}),
    });
  }
  const [first, ...rest] = items;
  return first ? [first, ...rest] : null;
}

function parseConfirmActions(raw: unknown): readonly [UiCardConfirmAction, ...UiCardConfirmAction[]] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 6) return null;
  const actions: UiCardConfirmAction[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const id = readTrimmedString(entry.id, 80);
    const label = readTrimmedString(entry.label, 80);
    if (!id || !label || seenIds.has(id)) return null;
    seenIds.add(id);
    const toneRaw = entry.tone;
    const tone: UiCardConfirmTone =
      toneRaw === 'primary' || toneRaw === 'secondary' || toneRaw === 'danger'
        ? toneRaw
        : 'secondary';
    actions.push({ id, label, tone });
  }
  const [first, ...rest] = actions;
  return first ? [first, ...rest] : null;
}

function parseKvRows(raw: unknown): readonly [UiCardKvRow, ...UiCardKvRow[]] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 60) return null;
  const rows: UiCardKvRow[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const key = readTrimmedString(entry.key, 120);
    const value =
      typeof entry.value === 'string'
        ? entry.value.trim().slice(0, 500)
        : typeof entry.value === 'number' || typeof entry.value === 'boolean'
          ? String(entry.value)
          : undefined;
    if (!key || value === undefined) return null;
    const mono = typeof entry.mono === 'boolean' ? entry.mono : undefined;
    rows.push({
      key,
      value,
      ...(mono !== undefined ? { mono } : {}),
    });
  }
  const [first, ...rest] = rows;
  return first ? [first, ...rest] : null;
}

function parseFormOptions(raw: unknown): readonly [UiCardFormOption, ...UiCardFormOption[]] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 40) return null;
  const options: UiCardFormOption[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const val = entry.trim().slice(0, 120);
      if (!val || seen.has(val)) return null;
      seen.add(val);
      options.push({ value: val, label: val });
    } else if (isRecord(entry)) {
      const val = readTrimmedString(entry.value, 120);
      const label = readTrimmedString(entry.label, 160) ?? val;
      if (!val || !label || seen.has(val)) return null;
      seen.add(val);
      options.push({ value: val, label });
    } else {
      return null;
    }
  }
  const [first, ...rest] = options;
  return first ? [first, ...rest] : null;
}

function parseFormFields(raw: unknown): readonly [UiCardFormField, ...UiCardFormField[]] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 24) return null;
  const fields: UiCardFormField[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const id = readTrimmedString(entry.id, 80);
    const label = readTrimmedString(entry.label, 160);
    const type = entry.type;
    if (!id || !label || seenIds.has(id)) return null;
    seenIds.add(id);

    if (type === 'text') {
      const placeholder = readTrimmedString(entry.placeholder, 160);
      const defaultValue = typeof entry.defaultValue === 'string' ? entry.defaultValue.slice(0, 500) : undefined;
      const required = typeof entry.required === 'boolean' ? entry.required : undefined;
      fields.push({
        id,
        label,
        type: 'text',
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(required !== undefined ? { required } : {}),
      });
    } else if (type === 'select') {
      const options = parseFormOptions(entry.options);
      if (!options) return null;
      const defaultValue = readTrimmedString(entry.defaultValue, 120);
      const required = typeof entry.required === 'boolean' ? entry.required : undefined;
      fields.push({
        id,
        label,
        type: 'select',
        options,
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(required !== undefined ? { required } : {}),
      });
    } else if (type === 'checkbox') {
      const defaultValue = typeof entry.defaultValue === 'boolean' ? entry.defaultValue : undefined;
      fields.push({
        id,
        label,
        type: 'checkbox',
        ...(defaultValue !== undefined ? { defaultValue } : {}),
      });
    } else {
      return null;
    }
  }
  const [first, ...rest] = fields;
  return first ? [first, ...rest] : null;
}

/**
 * Strictly parse and validate a `ui-card` / `tailagent-card` JSON fence payload.
 * Returns `null` on invalid JSON or any schema violation (caller falls back to code block).
 */
export function parseUiCard(rawJson: string): UiCardSpec | null {
  if (!rawJson || rawJson.length > 100_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const title = readTrimmedString(parsed.title, 160);
  if (!title) return null;

  const subtitle = readTrimmedString(parsed.subtitle, 200);
  const description = readTrimmedString(parsed.description, 500);
  const targetPeer = readOptionalTargetPeer(parsed.targetPeer);
  const submitLabel = readTrimmedString(parsed.submitLabel, 60);

  const base: UiCardBase = {
    title,
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(targetPeer !== undefined ? { targetPeer } : {}),
    ...(submitLabel !== undefined ? { submitLabel } : {}),
  };

  const kind = parsed.kind;
  if (kind === 'select') {
    const items = parseSelectItems(parsed.items);
    if (!items) return null;
    return {
      ...base,
      kind: 'select',
      multiple: parsed.multiple === true,
      items,
    };
  }
  if (kind === 'confirm') {
    const actions = parseConfirmActions(parsed.actions);
    if (!actions) return null;
    return {
      ...base,
      kind: 'confirm',
      actions,
    };
  }
  if (kind === 'kv') {
    const rows = parseKvRows(parsed.rows);
    if (!rows) return null;
    return {
      ...base,
      kind: 'kv',
      rows,
    };
  }
  if (kind === 'form') {
    const fields = parseFormFields(parsed.fields);
    if (!fields) return null;
    return {
      ...base,
      kind: 'form',
      fields,
    };
  }
  return null;
}

export function resolveCardTargetHandle(params: {
  readonly card: UiCardSpec;
  readonly senderHandle: string;
  readonly members: readonly RoomMember[];
}): string | null {
  if (params.card.targetPeer) return params.card.targetPeer;
  const senderLower = params.senderHandle.trim().toLowerCase();
  if (!senderLower) return null;
  const senderMember = params.members.find((m) => m.handle.toLowerCase() === senderLower);
  if (senderMember?.kind === 'agent') return senderMember.handle;
  if (HANDLE_RE.test(params.senderHandle.trim())) return params.senderHandle.trim();
  return null;
}

export type UiCardSubmissionInput =
  | {
      readonly kind: 'select';
      readonly selectedIds: readonly string[];
    }
  | {
      readonly kind: 'confirm';
      readonly actionId: string;
    }
  | {
      readonly kind: 'form';
      readonly values: Readonly<Record<string, string | boolean>>;
    };

export interface FormattedUiCardSubmission {
  readonly message: string;
  readonly summary: string;
}

/**
 * Format a deterministic, human-readable structured room message that wakes the target
 * peer agent immediately with exact selected IDs/values (zero wire-protocol changes).
 */
export function formatUiCardSubmission(params: {
  readonly card: UiCardSpec;
  readonly submission: UiCardSubmissionInput;
  readonly senderHandle: string;
  readonly members: readonly RoomMember[];
}): FormattedUiCardSubmission {
  const targetHandle = resolveCardTargetHandle({
    card: params.card,
    senderHandle: params.senderHandle,
    members: params.members,
  });
  const prefix = targetHandle ? `@${targetHandle} ` : '';

  if (params.card.kind === 'select' && params.submission.kind === 'select') {
    const selectedSet = new Set(params.submission.selectedIds);
    const chosen = params.card.items.filter((item) => selectedSet.has(item.id));
    const lines = chosen.map((item) =>
      item.meta ? `- \`${item.id}\` — ${item.label} (${item.meta})` : `- \`${item.id}\` — ${item.label}`,
    );
    const summary = chosen.map((item) => item.label).join(', ');
    const message = [
      `${prefix}[${params.card.title}]`,
      `Selected (${chosen.length}):`,
      ...lines,
    ].join('\n');
    return { message, summary };
  }

  if (params.card.kind === 'confirm' && params.submission.kind === 'confirm') {
    const actionId = params.submission.actionId;
    const action = params.card.actions.find((a) => a.id === actionId);
    const label = action?.label ?? actionId;
    const message = `${prefix}[${params.card.title}] \`${actionId}\` — ${label}`;
    return { message, summary: label };
  }

  if (params.card.kind === 'form' && params.submission.kind === 'form') {
    const lines: string[] = [];
    const summaryParts: string[] = [];
    for (const field of params.card.fields) {
      const val = params.submission.values[field.id];
      const rendered = typeof val === 'boolean' ? (val ? 'true' : 'false') : String(val ?? '').trim();
      lines.push(`- \`${field.id}\` (${field.label}): ${rendered ? `\`${rendered}\`` : '(empty)'}`);
      if (rendered) summaryParts.push(`${field.label}: ${rendered}`);
    }
    const message = [`${prefix}[${params.card.title}]`, ...lines].join('\n');
    return { message, summary: summaryParts.join(' · ') || params.card.title };
  }

  return {
    message: `${prefix}[${params.card.title}]`,
    summary: params.card.title,
  };
}

export interface PersistedCardSubmission {
  readonly submittedAt: number;
  readonly summary: string;
}

export function buildUiCardStorageKey(roomId: string, messageId: string, cardIndex: number): string {
  return `tailagent:ui-card:v1:${roomId}:${messageId}:${cardIndex}`;
}

export function loadPersistedCardSubmission(key: string): PersistedCardSubmission | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.submittedAt !== 'number' || typeof parsed.summary !== 'string') return null;
    return { submittedAt: parsed.submittedAt, summary: parsed.summary };
  } catch {
    return null;
  }
}

export function savePersistedCardSubmission(key: string, value: PersistedCardSubmission | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota or restricted-mode errors cleanly.
  }
}
