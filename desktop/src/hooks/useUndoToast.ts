import { useEffect, useRef, useState } from "react";

export interface UndoItem {
  syncId: string;
  label: string;
}

export function useUndoToast(durationMs = 6000) {
  const [undoItem, setUndoItem] = useState<UndoItem | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const showUndo = (item: UndoItem) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setUndoItem(item);
    timerRef.current = setTimeout(() => {
      setUndoItem((cur) => (cur?.syncId === item.syncId ? null : cur));
    }, durationMs);
  };

  const clearUndo = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setUndoItem(null);
  };

  return { undoItem, showUndo, clearUndo };
}
