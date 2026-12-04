/** Saved sidebar views: a named filter query per sidebar section, stored as a JSON setting. */

export const SAVED_VIEW_SECTIONS = ['hosts', 'sftp', 'databases', 's3'] as const;
export type SavedViewSection = (typeof SAVED_VIEW_SECTIONS)[number];

export interface SavedView {
  id: string;
  name: string;
  query: string;
}

export const MAX_SAVED_VIEWS = 50;
const MAX_TEXT = 200;

export const savedViewsSettingKey = (section: SavedViewSection) => `sidebar.views.${section}`;

/** Every whitespace-separated term must appear in the text (case-insensitive). */
export function matchesQuery(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term));
}

/** Tolerant parse: drops anything malformed instead of failing the sidebar. */
export function parseSavedViews(raw: string | null | undefined): SavedView[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (view): view is SavedView =>
        !!view &&
        typeof view.id === 'string' &&
        typeof view.name === 'string' &&
        typeof view.query === 'string' &&
        view.name.trim() !== '' &&
        view.query.trim() !== ''
    )
    .slice(0, MAX_SAVED_VIEWS)
    .map(({ id, name, query }) => ({
      id,
      name: name.slice(0, MAX_TEXT),
      query: query.slice(0, MAX_TEXT),
    }));
}

export function addSavedView(
  views: SavedView[],
  name: string,
  query: string,
  id: string
): SavedView[] {
  const view = { id, name: name.trim().slice(0, MAX_TEXT), query: query.trim().slice(0, MAX_TEXT) };
  return [...views, view].slice(-MAX_SAVED_VIEWS);
}
