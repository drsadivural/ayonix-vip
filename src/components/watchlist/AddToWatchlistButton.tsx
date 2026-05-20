import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Eye } from "lucide-react";
import WatchlistDialog from "./WatchlistDialog";
import { useWatchlist } from "@/hooks/useWatchlist";

interface Props { personId: string; personName?: string; enrollmentId?: string | null; size?: "sm" | "default"; variant?: "outline" | "ghost" | "default"; }

export default function AddToWatchlistButton({ personId, personName, enrollmentId, size = "sm", variant = "outline" }: Props) {
  const [open, setOpen] = useState(false);
  const { data: items } = useWatchlist();
  const existing = (items || []).find((i) => i.person_id === personId && (i.enrollment_id || null) === (enrollmentId || null));
  return (
    <>
      <Button size={size} variant={variant} onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <Eye className="w-4 h-4 mr-2" />
        {existing ? "Edit watch" : "Watch"}
      </Button>
      <WatchlistDialog open={open} onOpenChange={setOpen} personId={personId} personName={personName} enrollmentId={enrollmentId || null} existing={existing as any} />
    </>
  );
}
