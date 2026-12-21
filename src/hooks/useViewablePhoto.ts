/**
 * An event photo as it is best seen: lifted when the face is dark (see
 * lib/photoLight), with the original a click away. The stored photo is not
 * changed.
 */
import { useEffect, useState } from "react";
import { brightenPhoto } from "@/lib/photoLight";

export interface ViewablePhoto {
  /** What to show: the lifted photo, or the original. */
  src: string | null;
  /** The photo was dark, and a lifted one is ready. */
  lifted: boolean;
  /** Lifted, but the original is shown, as asked. */
  showingOriginal: boolean;
  /** Almost no light reached the camera: nothing could be lifted. */
  nearlyBlack: boolean;
  toggleOriginal: () => void;
}

export function useViewablePhoto(src: string | null | undefined): ViewablePhoto {
  const [lit, setLit] = useState<{ for: string; url: string | null; nearlyBlack: boolean } | null>(null);
  // The photo whose original was asked for: another photo starts lifted again.
  const [originalOf, setOriginalOf] = useState<string | null>(null);

  useEffect(() => {
    if (!src) return;
    let alive = true;
    let made: string | null = null;
    brightenPhoto(src).then(
      (r) => {
        if (!alive) {
          if (r?.url) URL.revokeObjectURL?.(r.url);
          return;
        }
        made = r?.url ?? null;
        setLit({ for: src, url: made, nearlyBlack: !!r?.nearlyBlack });
      },
      () => {},
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL?.(made);
    };
  }, [src]);

  const mine = src && lit?.for === src ? lit : null;
  const lifted = !!mine?.url;
  const showingOriginal = lifted && originalOf === src;
  return {
    src: lifted && !showingOriginal ? mine!.url : src ?? null,
    lifted,
    showingOriginal,
    nearlyBlack: !!mine?.nearlyBlack,
    toggleOriginal: () => setOriginalOf((o) => (o === src ? null : src ?? null)),
  };
}
