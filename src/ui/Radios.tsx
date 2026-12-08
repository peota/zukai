/**
 * A row of chips, one of them chosen: the status bar's switches (Rich or
 * Markdown, Edit, Split or Preview) and a diff Tab's layout. One stop in the
 * Tab order (the chosen chip); the arrow keys choose another. A click
 * leaves the keyboard where it was.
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
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const at = options.findIndex((o) => o.id === value);
    const next = options[(at + step + options.length) % options.length];
    onChange(next.id);
    const buttons =
      e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
    buttons[options.indexOf(next)]?.focus();
  };
  return (
    <div
      onKeyDown={onKeyDown}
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
          tabIndex={value === m.id ? 0 : -1}
          aria-checked={value === m.id}
          onMouseDown={(e) => e.preventDefault()}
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
