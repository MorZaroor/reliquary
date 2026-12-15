import { useEffect, useRef, useState } from "react";

export function fitCell(width: number, height: number, cols: number, rows: number, min = 34): number {
  if (width < 1 || height < 1 || cols < 1 || rows < 1) return min;
  return Math.max(min, Math.floor(Math.min(width / cols, height / rows)));
}

export function fitScale(width: number, height: number, naturalWidth: number, naturalHeight: number, min = 0.5): number {
  if (width < 1 || height < 1 || naturalWidth < 1 || naturalHeight < 1) return min;
  return Math.max(min, Math.min(width / naturalWidth, height / naturalHeight));
}

export function useStageBox() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      setBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, box };
}
