import { memo } from "react";
import type { GridPreset } from "@/types/verification";

interface GridPresetSelectorProps {
  value: GridPreset;
  onChange: (preset: GridPreset) => void;
  maxCameras: number;
}

const PRESETS: Array<{ id: GridPreset; label: string; icon: React.ReactNode; minCams: number }> = [
  {
    id: "1x1",
    label: "Single",
    minCams: 1,
    icon: (
      <div className="w-5 h-4 border border-current rounded-[1px]" />
    ),
  },
  {
    id: "2x1",
    label: "Side by side",
    minCams: 2,
    icon: (
      <div className="w-5 h-4 grid grid-cols-2 gap-[1px]">
        <div className="border border-current rounded-[1px]" />
        <div className="border border-current rounded-[1px]" />
      </div>
    ),
  },
  {
    id: "2x2",
    label: "Quad",
    minCams: 3,
    icon: (
      <div className="w-5 h-4 grid grid-cols-2 grid-rows-2 gap-[1px]">
        <div className="border border-current rounded-[1px]" />
        <div className="border border-current rounded-[1px]" />
        <div className="border border-current rounded-[1px]" />
        <div className="border border-current rounded-[1px]" />
      </div>
    ),
  },
  {
    id: "1+2",
    label: "Focus + 2",
    minCams: 3,
    icon: (
      <div className="w-5 h-4 grid grid-cols-2 grid-rows-2 gap-[1px]">
        <div className="border border-current rounded-[1px] row-span-2" />
        <div className="border border-current rounded-[1px]" />
        <div className="border border-current rounded-[1px]" />
      </div>
    ),
  },
];

const GridPresetSelector = memo(function GridPresetSelector({
  value,
  onChange,
  maxCameras,
}: GridPresetSelectorProps) {
  return (
    <div className="flex items-center gap-1">
      {PRESETS.filter((p) => p.minCams <= Math.max(maxCameras, 1)).map((p) => (
        <button
          key={p.id}
          onClick={() => onChange(p.id)}
          title={p.label}
          className={`p-1.5 rounded transition-all ${
            value === p.id
              ? "text-primary bg-primary/10"
              : "text-muted-foreground/40 hover:text-muted-foreground hover:bg-accent/20"
          }`}
        >
          {p.icon}
        </button>
      ))}
    </div>
  );
});

export default GridPresetSelector;
