import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { cn } from "@/lib/utils";
import {
  WEEKDAYS,
  addDays,
  addMonths,
  formatPlainDate,
  formatYearMonth,
  isoWeekdayIndex,
  monthGrid,
  parsePlainDate,
  samePlainDate,
  todayPlainDate,
  type PlainDate,
} from "@/lib/calendarDate";

interface CalendarPopupProps {
  id: string;
  /** Current field value (yyyy-MM-dd or partial/empty) */
  value: string;
  onSelect: (value: string) => void;
  onClose: () => void;
  /** The button that opened the popup; focus returns here on Escape/select */
  triggerRef: RefObject<HTMLButtonElement | null>;
}

/**
 * Non-modal date-picker dialog: a yyyy-MM heading with previous/next month
 * buttons and an ARIA grid of days (one tab stop, roving tabindex).
 *
 * Keys in the grid: arrows ±1 day / ±1 week, Home/End start/end of week,
 * PageUp/PageDown ±1 month (Shift: ±1 year), Enter/Space select, Escape close.
 * The grid is a fixed 7-column calendar, so arrow moves are date arithmetic
 * (they may cross into the next/previous month) rather than geometry.
 */
export function CalendarPopup({ id, value, onSelect, onClose, triggerRef }: CalendarPopupProps) {
  const selected = parsePlainDate(value);
  const today = todayPlainDate();
  const [focused, setFocused] = useState<PlainDate>(selected ?? today);
  const containerRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLTableElement>(null);
  const focusGrid = useRef(true);
  const headingId = useId();

  const weeks = monthGrid(focused.year, focused.month);

  // Move DOM focus to the focused day after keyboard navigation / on open.
  useEffect(() => {
    if (!focusGrid.current) return;
    const btn = gridRef.current?.querySelector<HTMLButtonElement>(
      `button[data-date="${formatPlainDate(focused)}"]`
    );
    btn?.focus();
  }, [focused]);

  // Follow a date typed into the field while the popup is open, without
  // pulling focus out of the input.
  useEffect(() => {
    const typed = parsePlainDate(value);
    if (!typed) return;
    focusGrid.current = false;
    setFocused((f) => (samePlainDate(f, typed) ? f : typed));
  }, [value]);

  // Light dismiss: pointer down outside the popup and its trigger closes it.
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [onClose, triggerRef]);

  function closeAndReturnFocus() {
    onClose();
    triggerRef.current?.focus();
  }

  function choose(d: PlainDate) {
    onSelect(formatPlainDate(d));
    closeAndReturnFocus();
  }

  function moveTo(d: PlainDate) {
    focusGrid.current = true;
    setFocused(d);
  }

  function changeMonth(delta: number) {
    // Header buttons keep focus on themselves; only the visible month changes.
    focusGrid.current = false;
    setFocused((f) => addMonths(f, delta));
  }

  function onGridKeyDown(e: KeyboardEvent<HTMLTableElement>) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    let next: PlainDate | null = null;
    switch (e.key) {
      case "ArrowLeft":
        next = addDays(focused, -1);
        break;
      case "ArrowRight":
        next = addDays(focused, 1);
        break;
      case "ArrowUp":
        next = addDays(focused, -7);
        break;
      case "ArrowDown":
        next = addDays(focused, 7);
        break;
      case "Home":
        next = addDays(focused, -isoWeekdayIndex(focused));
        break;
      case "End":
        next = addDays(focused, 6 - isoWeekdayIndex(focused));
        break;
      case "PageUp":
        next = addMonths(focused, e.shiftKey ? -12 : -1);
        break;
      case "PageDown":
        next = addMonths(focused, e.shiftKey ? 12 : 1);
        break;
      default:
        return;
    }
    e.preventDefault();
    moveTo(next);
  }

  function onContainerKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // don't also close an enclosing sheet/dialog
      closeAndReturnFocus();
    }
  }

  return (
    <div
      ref={containerRef}
      id={id}
      role="dialog"
      aria-modal="false"
      data-calendar-popup=""
      aria-labelledby={headingId}
      onKeyDown={onContainerKeyDown}
      onBlur={(e) => {
        // Close when focus leaves the popup (e.g. Tab past the last control).
        const next = e.relatedTarget as Node | null;
        if (next && !containerRef.current?.contains(next) && !triggerRef.current?.contains(next)) {
          onClose();
        }
      }}
      className="absolute right-0 top-full z-50 mt-1 w-72 rounded-md border border-border bg-popover p-3 text-popover-foreground shadow-lg"
    >
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={() => changeMonth(-1)}
          aria-label="Previous month"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <h2 id={headingId} aria-live="polite" className="font-mono text-sm font-semibold">
          {formatYearMonth(focused.year, focused.month)}
        </h2>
        <button
          type="button"
          onClick={() => changeMonth(1)}
          aria-label="Next month"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <table
        ref={gridRef}
        role="grid"
        aria-labelledby={headingId}
        onKeyDown={onGridKeyDown}
        className="w-full border-collapse text-center text-sm"
      >
        <thead>
          <tr>
            {WEEKDAYS.map((w) => (
              <th key={w.short} scope="col" abbr={w.long} className="pb-1 text-xs font-medium">
                {w.short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={formatPlainDate(week[0])}>
              {week.map((d) => {
                const iso = formatPlainDate(d);
                const isFocused = samePlainDate(d, focused);
                const isSelected = samePlainDate(d, selected);
                const isToday = samePlainDate(d, today);
                const outside = d.month !== focused.month;
                return (
                  <td key={iso} role="gridcell" aria-selected={isSelected} className="p-0.5">
                    <button
                      type="button"
                      data-date={iso}
                      tabIndex={isFocused ? 0 : -1}
                      aria-label={iso}
                      aria-current={isToday ? "date" : undefined}
                      onClick={() => choose(d)}
                      onFocus={() => {
                        if (!isFocused) setFocused(d);
                      }}
                      className={cn(
                        "h-8 w-8 rounded-md font-mono text-xs transition-colors",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        outside ? "opacity-50" : "",
                        isSelected
                          ? "bg-primary font-semibold text-primary-foreground"
                          : "hover:bg-accent",
                        isToday && !isSelected ? "underline underline-offset-4" : ""
                      )}
                    >
                      {d.day}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
