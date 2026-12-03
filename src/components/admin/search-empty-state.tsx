interface SearchEmptyStateProps {
  query: string;
  /** Fallback message when there is no active search (e.g. "Aucun code"). */
  emptyLabel: string;
}

/** Empty list message, aware of the contextual header search. */
export function SearchEmptyState({ query, emptyLabel }: SearchEmptyStateProps) {
  const q = query.trim();
  return (
    <p
      role="status"
      className="py-10 text-center text-sm"
      style={{ color: "var(--text-muted)" }}
    >
      {q ? `Aucun résultat pour “${q}”` : emptyLabel}
    </p>
  );
}
