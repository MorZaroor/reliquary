import { useEffect, useState, type RefObject } from "react";

export function visibleRange(
  scrollTop: number,
  viewHeight: number,
  rowHeight: number,
  count: number,
  overscan: number,
): { start: number; end: number } {
  if (count <= 0 || rowHeight <= 0 || viewHeight <= 0) return { start: 0, end: Math.max(0, count) };
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(count, Math.ceil((scrollTop + viewHeight) / rowHeight) + overscan);
  return { start, end: Math.max(start, end) };
}

/** Tracks which rows of a scrolling list are on screen. */
export function useVisibleRows(
  scroller: RefObject<HTMLElement | null>,
  count: number,
  rowHeight: number,
  overscan = 8,
): { start: number; end: number } {
  const [range, setRange] = useState(() => visibleRange(0, 640, rowHeight, count, overscan));

  useEffect(() => {
    const element = scroller.current;
    if (!element) {
      setRange(visibleRange(0, 640, rowHeight, count, overscan));
      return;
    }
    const update = () => {
      setRange(visibleRange(element.scrollTop, element.clientHeight, rowHeight, count, overscan));
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [scroller, count, rowHeight, overscan]);

  return range;
}
