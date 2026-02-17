interface Props {
  status: string;
}

export default function StatusPill({ status }: Props) {
  const s = status.toUpperCase();
  if (s === "ONLINE")
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-success">
        <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
        Online
      </span>
    );
  if (s === "OFFLINE")
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" />
        Offline
      </span>
    );
  if (s === "RECONNECTING")
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-warning">
        <span className="w-1.5 h-1.5 rounded-full bg-warning animate-pulse" />
        Reconnecting
      </span>
    );
  if (s === "ERROR")
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
        <span className="w-1.5 h-1.5 rounded-full bg-destructive" />
        Error
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" />
      {status}
    </span>
  );
}
