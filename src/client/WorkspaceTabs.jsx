import React from 'react';

/**
 * Generic segmented workspace switcher. Workspaces are data, not hard-coded
 * branches: pass `[{ id, label }]` from a registry or the host component.
 */
export default function WorkspaceTabs({ items = [], value, onChange, ariaLabel = '', className = '' }) {
  return (
    <div className={`rs-workspace-tabs ${className}`.trim()} role="tablist" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          tabIndex={value === item.id ? 0 : -1}
          className={`rs-workspace-tab${value === item.id ? ' is-active' : ''}`}
          title={item.title || item.label}
          onClick={() => onChange(item.id)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const index = items.findIndex((entry) => entry.id === value);
            const nextIndex = event.key === 'Home' ? 0
              : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowRight' ? (index + 1 + items.length) % items.length
                  : (index - 1 + items.length) % items.length;
            onChange(items[nextIndex].id);
          }}
        >{item.label}</button>
      ))}
    </div>
  );
}
