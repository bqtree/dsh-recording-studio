/**
 * UI dictionaries. DSH 0.3 ships common dictionaries for these eight
 * languages; language-pack plugins can extend DSH with more ids, which fall
 * back through the DSH locale chain to English.
 */
import zh from './locales/zh.js';
import en from './locales/en.js';
import ja from './locales/ja.js';
import es from './locales/es.js';
import fr from './locales/fr.js';
import de from './locales/de.js';
import ru from './locales/ru.js';
import pt from './locales/pt.js';

export const DICTS = { zh, en, ja, es, fr, de, ru, pt };
export const LOCALE_IDS = Object.keys(DICTS);

function normalizeLocaleTag(value) {
  return String(value || '').trim().toLowerCase().replace(/_/g, '-');
}

/**
 * Resolve a DSH/BCP-47 locale tag to one of our dictionaries.
 * Exact ids win, region variants use the base language, and unknown
 * language-pack ids follow the DSH locale catalog's fallback chain.
 */
export function resolveLocale(active, locales = []) {
  const catalog = Array.isArray(locales) ? locales : [];
  const byId = new Map();
  for (const entry of catalog) {
    if (!entry || typeof entry !== 'object') continue;
    const id = normalizeLocaleTag(entry.id);
    if (id) byId.set(id, entry);
  }
  const match = (tag) => {
    if (!tag) return '';
    if (Object.prototype.hasOwnProperty.call(DICTS, tag)) return tag;
    const base = tag.split('-')[0];
    return Object.prototype.hasOwnProperty.call(DICTS, base) ? base : '';
  };
  let tag = normalizeLocaleTag(active);
  if (!tag) return 'en';
  const visited = new Set();
  while (tag && !visited.has(tag)) {
    visited.add(tag);
    const found = match(tag);
    if (found) return found;
    const meta = byId.get(tag);
    tag = meta ? normalizeLocaleTag(meta.fallback) : '';
  }
  // A region tag with no catalog metadata still maps by its base language.
  return match(normalizeLocaleTag(active).split('-')[0]) || 'en';
}
