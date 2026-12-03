/**
 * Client-side search helpers shared by the admin tabs.
 * Matching is case-insensitive and accent-insensitive ("Hélène" matches "helene").
 */

type Searchable = string | number | null | undefined;

export function normalizeSearch(value: Searchable): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Returns true when every whitespace-separated term of `query` is found in at least
 * one of `fields`. An empty query matches everything.
 */
export function matchesSearch(query: string | undefined, fields: Searchable[]): boolean {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = fields.map(normalizeSearch).filter(Boolean).join(" \u0000 ");
  return terms.every((term) => haystack.includes(term));
}

/**
 * Pulls whole-word status keywords out of `query` so they can be matched exactly
 * (substring matching would make "actif" match "inactif").
 * `vocabulary` maps normalized keywords to a status value, e.g. { actif: "active" }.
 */
export function extractStatusTerms<S extends string>(
  query: string | undefined,
  vocabulary: Record<string, S>,
): { statuses: S[]; rest: string } {
  const statuses: S[] = [];
  const rest: string[] = [];
  for (const term of normalizeSearch(query).split(/\s+/).filter(Boolean)) {
    if (Object.prototype.hasOwnProperty.call(vocabulary, term)) statuses.push(vocabulary[term]);
    else rest.push(term);
  }
  return { statuses, rest: rest.join(" ") };
}
