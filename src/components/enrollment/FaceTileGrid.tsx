/**
 * Shared face tile grid with Gmail-style subtle multi-selection.
 * Supports: click toggle, Ctrl/Cmd+click, Shift+click range, Select All, Clear.
 */
import { useState, useCallback, useRef, useMemo } from "react";
import { Check, CheckSquare2, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface FaceTileItem {
  id: string;
  thumbnail: string;
  confidence?: number;
  frameTimestamp?: number;
  seenCount?: number;
  /** a short caption, such as which way the face was turned */
  label?: string;
}

interface FaceTileGridProps {
  faces: FaceTileItem[];
  /** Called with array of selected face IDs when user clicks "Add to Enrollment Set" */
  onAddSelected: (selectedIds: string[]) => void;
  /** Label for the add button, default: "Add X Face(s) to Enrollment Set" */
  addLabel?: string;
  /** Optional clear all handler (e.g. the Video panel) */
  onClearAll?: () => void;
  /** Show timestamp badge on tiles */
  showTimestamp?: boolean;
  /** Show seen count badge on tiles */
  showSeenCount?: boolean;
}

export default function FaceTileGrid({
  faces,
  onAddSelected,
  addLabel,
  onClearAll,
  showTimestamp = false,
  showSeenCount = false,
}: FaceTileGridProps) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedRef = useRef<number | null>(null);

  const faceIds = useMemo(() => faces.map(f => f.id), [faces]);

  // Clean stale selections when faces change
  const validSelected = useMemo(() => {
    const valid = new Set<string>();
    const idSet = new Set(faceIds);
    selectedIds.forEach(id => { if (idSet.has(id)) valid.add(id); });
    return valid;
  }, [selectedIds, faceIds]);

  const handleTileClick = useCallback((id: string, index: number, e: React.MouseEvent) => {
    e.preventDefault();
    setSelectedIds(prev => {
      const next = new Set(prev);

      if (e.shiftKey && lastClickedRef.current !== null) {
        // Shift+click: select range
        const from = Math.min(lastClickedRef.current, index);
        const to = Math.max(lastClickedRef.current, index);
        for (let i = from; i <= to; i++) {
          next.add(faceIds[i]);
        }
      } else if (e.ctrlKey || e.metaKey) {
        // Ctrl/Cmd+click: toggle without clearing
        if (next.has(id)) next.delete(id);
        else next.add(id);
      } else {
        // Normal click: toggle this one (multi-select, NOT single-select)
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }

      return next;
    });
    lastClickedRef.current = index;
  }, [faceIds]);

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(faceIds));
  }, [faceIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleAdd = useCallback(() => {
    const ids = Array.from(validSelected);
    if (ids.length === 0) return;
    onAddSelected(ids);
    // Don't clear selection — user must click "Clear" explicitly
  }, [validSelected, onAddSelected]);

  const selectedCount = validSelected.size;
  const allSelected = selectedCount === faces.length && faces.length > 0;

  if (faces.length === 0) return null;

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs text-muted-foreground">
          {faces.length} face{faces.length !== 1 ? "s" : ""} detected
          {selectedCount > 0 && (
            <span className="text-primary ml-1.5">· {selectedCount} selected</span>
          )}
        </p>
        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={allSelected ? clearSelection : selectAll}
            className="h-6 text-10 gap-1 px-2 text-muted-foreground hover:text-foreground"
          >
            {allSelected ? (
              <><CheckSquare2 className="w-3 h-3" /> Deselect all</>
            ) : (
              <><Square className="w-3 h-3" /> Select all</>
            )}
          </Button>
          {selectedCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={clearSelection}
              className="h-6 text-10 gap-1 px-2 text-muted-foreground hover:text-foreground"
            >
              Clear
            </Button>
          )}
          {onClearAll && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onClearAll}
              className="h-6 text-9 text-muted-foreground hover:text-destructive gap-1"
            >
              <Trash2 className="w-3 h-3" /> Clear all
            </Button>
          )}
        </div>
      </div>

      {/* Face tiles grid */}
      <div className="flex flex-wrap gap-2">
        {faces.map((face, index) => {
          const isSelected = validSelected.has(face.id);
          return (
            <button
              key={face.id}
              onClick={(e) => handleTileClick(face.id, index, e)}
              aria-selected={isSelected}
              className={`relative w-20 h-20 rounded overflow-hidden transition-all duration-150 group ${
                isSelected
                  ? "ring-1 ring-primary/40 border-2 border-primary bg-primary/5"
                  : "border-2 border-transparent hover:border-border/50"
              }`}
            >
              <img src={face.thumbnail} alt="" className="w-full h-full object-cover rounded-sm" />

              {/* Gmail-style subtle checkbox: hidden by default, visible on hover/selected */}
              <div
                className={`absolute top-1 left-1 w-4 h-4 rounded-sm flex items-center justify-center transition-opacity duration-150 ${
                  isSelected
                    ? "opacity-100 bg-primary text-primary-foreground"
                    : "opacity-0 group-hover:opacity-60 bg-background/80 text-muted-foreground"
                }`}
              >
                {isSelected ? (
                  <Check className="w-3 h-3" strokeWidth={2.5} />
                ) : (
                  <div className="w-3 h-3 border border-muted-foreground/40 rounded-sm" />
                )}
              </div>

              {/* Confidence badge */}
              {face.confidence !== undefined && (
                <div className="absolute bottom-0.5 right-0.5 text-7 bg-background/80 px-1 rounded text-muted-foreground">
                  {(face.confidence * 100).toFixed(0)}%
                </div>
              )}

              {/* Timestamp badge */}
              {showTimestamp && face.frameTimestamp !== undefined && (
                <div className="absolute bottom-0.5 left-0.5 text-7 bg-background/80 px-1 rounded text-muted-foreground">
                  {face.frameTimestamp.toFixed(1)}s
                </div>
              )}

              {/* Caption badge (e.g. a guided capture's view) */}
              {face.label && !(showTimestamp && face.frameTimestamp !== undefined) && (
                <div className="absolute bottom-0.5 left-0.5 text-7 bg-background/80 px-1 rounded text-foreground">
                  {face.label}
                </div>
              )}

              {/* Seen count badge */}
              {showSeenCount && (face.seenCount ?? 0) > 1 && (
                <div className="absolute top-0.5 right-0.5 text-7 bg-primary/80 text-primary-foreground px-1 rounded">
                  ×{face.seenCount}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Add button */}
      <Button size="sm" disabled={selectedCount === 0} onClick={handleAdd} className="text-xs h-8">
        {addLabel ?? `Add ${selectedCount} Face${selectedCount !== 1 ? "s" : ""} to Enrollment Set`}
      </Button>
    </div>
  );
}
