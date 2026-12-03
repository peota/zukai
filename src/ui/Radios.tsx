/**
 * A row of chips, one of them chosen: the status bar's switches (Rich or
 * Markdown, Edit, Split or Preview) and a diff Tab's layout. Out of the Tab
 * order, like the rest of the bars that hold it.
 */
export function Radios<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  options: { id: T; label: string }[];
  onChange(v: T): void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      title={hint ? `${label} (${hint})` : label}
      className="flex items-center gap-px rounded-[6px] bg-row-hover p-px"
    >
      {options.map((m) => (
        <button
          key={m.id}
          type="button"
          role="radio"
          tabIndex={-1}
          aria-checked={value === m.id}
          onClick={() => onChange(m.id)}
          className={
            "rounded-[5px] px-2.5 py-0.5 " +
            (value === m.id
              ? "bg-surface text-text shadow-tab"
              : "hover:text-text")
          }
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}
