/**
 * `text` with the first match of `query` (case-insensitive) marked, so a
 * search result shows why it's there. No query, or no match: the text.
 */
export function Highlight({ text, query }: { text: string; query?: string }) {
  const q = query?.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (!q || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-accent-soft text-text">
        {text.slice(at, at + q.length)}
      </mark>
      {text.slice(at + q.length)}
    </>
  );
}
