import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

export type SortDir = "asc" | "desc";
export type SortState<K extends string> = { key: K | null; dir: SortDir };

interface SortableHeaderProps<K extends string> {
  label: string;
  colKey: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  className?: string;
}

export function SortableHeader<K extends string>({
  label,
  colKey,
  sort,
  onSort,
  className = "",
}: SortableHeaderProps<K>) {
  const active = sort.key === colKey;

  return (
    <th
      scope="col"
      className={className}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
    >
      <button
        type="button"
        onClick={() => onSort(colKey)}
        className="inline-flex items-center gap-1 font-medium text-foreground hover:text-foreground transition-colors"
      >
        {label}
        {active ? (
          sort.dir === "asc" ? (
            <ArrowUp size={13} className="text-foreground" aria-hidden="true" />
          ) : (
            <ArrowDown size={13} className="text-foreground" aria-hidden="true" />
          )
        ) : (
          <ArrowUpDown size={13} className="opacity-40" aria-hidden="true" />
        )}
      </button>
    </th>
  );
}

/** Toggles sort: new key → asc; same key → flip dir */
export function nextSort<K extends string>(current: SortState<K>, key: K): SortState<K> {
  if (current.key === key) {
    return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: "asc" };
}

/** Shared collator: case-insensitive, numeric-aware ("Item 2" < "Item 10"). */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Generic string comparator — nulls/empty last */
function cmpStr(a: string, b: string, dir: SortDir): number {
  const emptyA = a === "";
  const emptyB = b === "";
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;
  const r = collator.compare(a, b);
  return dir === "asc" ? r : -r;
}

/** Generic number comparator */
function cmpNum(a: number, b: number, dir: SortDir): number {
  const r = a - b;
  return dir === "asc" ? r : -r;
}

/** Date comparator for ISO / yyyy-MM-dd strings — empty or unparseable values last */
function cmpDate(a: string, b: string, dir: SortDir): number {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  const badA = Number.isNaN(ta);
  const badB = Number.isNaN(tb);
  if (badA && badB) return 0;
  if (badA) return 1;
  if (badB) return -1;
  const r = ta - tb;
  return dir === "asc" ? r : -r;
}

/** Screen-reader text for a sort change, e.g. "Sorted by Name, ascending, 12 rows". */
function sortAnnouncement(label: string, dir: SortDir, rows: number): string {
  return `Sorted by ${label}, ${dir === "asc" ? "ascending" : "descending"}, ${rows} ${rows === 1 ? "row" : "rows"}`;
}

export const sortHelpers = { cmpStr, cmpNum, cmpDate, sortAnnouncement };
