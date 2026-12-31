import { useEffect, useMemo, useRef, useState } from 'react';
import { IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { TailAgentLocaleKey } from '../locales.ts';
import {
  filterStudioCommands,
  type CommandCategory,
  type CommandPaletteItem,
} from '../studio/command-search.ts';

interface CommandPaletteModalProps {
  readonly open: boolean;
  readonly items: readonly CommandPaletteItem[];
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onClose: () => void;
  readonly onSelectItem: (item: CommandPaletteItem) => void;
}

const CATEGORIES: readonly { readonly id: CommandCategory; readonly labelKey: TailAgentLocaleKey }[] = [
  { id: 'all', labelKey: 'cmdk.catAll' },
  { id: 'tasks', labelKey: 'cmdk.catTasks' },
  { id: 'plans', labelKey: 'cmdk.catPlans' },
  { id: 'cases', labelKey: 'cmdk.catCases' },
  { id: 'skills', labelKey: 'cmdk.catSkills' },
  { id: 'watches', labelKey: 'cmdk.catWatches' },
];

export function CommandPaletteModal({
  open,
  items,
  t,
  onClose,
  onSelectItem,
}: CommandPaletteModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CommandCategory>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(
    () => filterStudioCommands(items, query, category),
    [items, query, category],
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCategory('all');
    setActiveIndex(0);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, category]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0));
        return;
      }
      if (event.key === 'Enter') {
        const chosen = filtered[activeIndex];
        if (chosen) {
          event.preventDefault();
          onSelectItem(chosen);
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, filtered, activeIndex, onClose, onSelectItem]);

  if (!open) return null;

  return (
    <div
      className="ta-cmdk-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('cmdk.title')}
      data-testid="ta-cmdk-modal"
      onClick={onClose}
    >
      <div className="ta-cmdk-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="ta-cmdk-input-row">
          <input
            ref={inputRef}
            type="text"
            className="ta-cmdk-input"
            data-testid="ta-cmdk-input"
            value={query}
            placeholder={t('cmdk.placeholder')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd className="ta-cmdk-kbd">Esc</kbd>
          <button
            type="button"
            className="ta-ins-close-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>

        <div className="ta-cmdk-filters" role="tablist" data-testid="ta-cmdk-filters">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={category === cat.id}
              className={`ta-cmdk-filter-pill${category === cat.id ? ' ta-active' : ''}`}
              data-testid={`ta-cmdk-cat-${cat.id}`}
              onClick={() => setCategory(cat.id)}
            >
              {t(cat.labelKey)}
            </button>
          ))}
        </div>

        <div className="ta-cmdk-results" data-testid="ta-cmdk-results">
          {filtered.length === 0 ? (
            <div className="ta-cmdk-empty">{t('cmdk.empty')}</div>
          ) : (
            filtered.slice(0, 36).map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`ta-cmdk-item${idx === activeIndex ? ' ta-active' : ''}`}
                data-testid={`ta-cmdk-item-${item.category}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => onSelectItem(item)}
              >
                <div className="ta-cmdk-item-main">
                  <div className="ta-cmdk-item-title">{item.title}</div>
                  <div className="ta-cmdk-item-sub">{item.subtitle}</div>
                </div>
                {item.badge && (
                  <span className={`ta-cmdk-item-badge ta-tone-${item.badgeTone ?? 'neutral'}`}>
                    {item.badge}
                  </span>
                )}
              </button>
            ))
          )}
        </div>

        <div className="ta-cmdk-footer">
          <span>↑↓ {t('cmdk.hintNavigate')}</span>
          <span>↵ {t('cmdk.hintOpen')}</span>
        </div>
      </div>
    </div>
  );
}
