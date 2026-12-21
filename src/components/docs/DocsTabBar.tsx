/**
 * agenet.si — accessible tab list used by the /docs quickstart and protocol
 * schema sections. Selection follows focus: ArrowLeft / ArrowRight cycle,
 * Home / End jump to the ends, and Tab leaves the tab list.
 */

import { useRef, type KeyboardEvent } from 'react';

export interface DocsTabItem<T extends string = string> {
  id: T;
  label: string;
  testId: string;
}

interface DocsTabBarProps<T extends string> {
  label: string;
  items: readonly DocsTabItem<T>[];
  activeId: T;
  onChange: (id: T) => void;
  idPrefix: string;
  variant: 'underline' | 'segmented';
}

/**
 * The owning section renders one tabpanel per item with
 * `id="${idPrefix}-panel-${item.id}"` and
 * `aria-labelledby="${idPrefix}-tab-${item.id}"`; this component keeps the
 * matching tab ids and aria-controls in sync.
 */
export default function DocsTabBar<T extends string>({
  label,
  items,
  activeId,
  onChange,
  idPrefix,
  variant,
}: DocsTabBarProps<T>) {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const count = items.length;
    if (count === 0) return;

    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (index + 1) % count;
        break;
      case 'ArrowLeft':
        nextIndex = (index - 1 + count) % count;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = count - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const next = items[nextIndex];
    if (!next) return;
    onChange(next.id);
    const node = tabRefs.current[next.id];
    if (node) node.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      className={`docs-tabs docs-tabs-${variant}`}
    >
      {items.map((item, index) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            ref={(node) => {
              tabRefs.current[item.id] = node;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${item.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${item.id}`}
            tabIndex={selected ? 0 : -1}
            data-testid={item.testId}
            className={`docs-tab${selected ? ' is-selected' : ''}`}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
