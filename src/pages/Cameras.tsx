import { useState } from "react";
import { Camera, Plus, Wifi, WifiOff, AlertCircle, Maximize2, Settings } from "lucide-react";

const mockCameras = [
  { id: 1, name: "Entrance A", ip: "192.168.1.101", status: "online", resolution: "1080p", fps: 30, detections: 234 },
  { id: 2, name: "Lobby B", ip: "192.168.1.102", status: "online", resolution: "4K", fps: 25, detections: 187 },
  { id: 3, name: "Parking C", ip: "192.168.1.103", status: "online", resolution: "1080p", fps: 30, detections: 92 },
  { id: 4, name: "Gate D", ip: "192.168.1.104", status: "offline", resolution: "720p", fps: 15, detections: 0 },
  { id: 5, name: "Hall E", ip: "192.168.1.105", status: "online", resolution: "1080p", fps: 30, detections: 156 },
  { id: 6, name: "Server Room", ip: "192.168.1.106", status: "error", resolution: "1080p", fps: 0, detections: 0 },
  { id: 7, name: "Roof Access", ip: "192.168.1.107", status: "online", resolution: "4K", fps: 20, detections: 12 },
  { id: 8, name: "Basement", ip: "192.168.1.108", status: "online", resolution: "1080p", fps: 30, detections: 45 },
];

const StatusIndicator = ({ status }: { status: string }) => {
  if (status === "online")
    return <span className="flex items-center gap-1.5 text-xs text-success"><span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />Online</span>;
  if (status === "offline")
    return <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><WifiOff className="w-3 h-3" />Offline</span>;
  return <span className="flex items-center gap-1.5 text-xs text-warning"><AlertCircle className="w-3 h-3" />Error</span>;
};

const Cameras = () => {
  const [selectedCamera, setSelectedCamera] = useState<number | null>(null);

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Cameras</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">
            {mockCameras.filter(c => c.status === "online").length} of {mockCameras.length} cameras online
          </p>
        </div>
        <div className="flex gap-3">
          <button className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
            <Wifi className="w-4 h-4" strokeWidth={1.5} />
            Auto-Scan
          </button>
          <button className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
            <Plus className="w-4 h-4" strokeWidth={1.5} />
            Add Camera
          </button>
        </div>
      </div>

      {/* Selected camera full view */}
      {selectedCamera !== null && (
        <div className="glass-card rounded p-6 opacity-0 animate-fade-in">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-display text-xl text-foreground">
              {mockCameras.find(c => c.id === selectedCamera)?.name}
            </h3>
            <button
              onClick={() => setSelectedCamera(null)}
              className="text-muted-foreground hover:text-foreground transition-colors text-sm"
            >
              Close
            </button>
          </div>
          <div className="aspect-video bg-background rounded flex items-center justify-center border border-border/30">
            <div className="text-center">
              <Camera className="w-12 h-12 text-muted-foreground/30 mx-auto mb-3" strokeWidth={1} />
              <p className="text-sm text-muted-foreground">Live stream · RTSP connected</p>
              <p className="text-xs text-muted-foreground/50 mt-1">
                {mockCameras.find(c => c.id === selectedCamera)?.ip}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Camera grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {mockCameras.map((cam, i) => (
          <div
            key={cam.id}
            className={`glass-card rounded overflow-hidden group cursor-pointer transition-all duration-500 hover:border-primary/20 opacity-0 animate-fade-in ${
              cam.status !== "online" ? "opacity-60" : ""
            }`}
            style={{ animationDelay: `${i * 80}ms` }}
            onClick={() => cam.status === "online" && setSelectedCamera(cam.id)}
          >
            {/* Preview area */}
            <div className="aspect-video bg-background relative flex items-center justify-center">
              <Camera className="w-8 h-8 text-muted-foreground/20" strokeWidth={1} />
              {cam.status === "online" && (
                <>
                  <div className="absolute top-2 left-2">
                    <span className="flex items-center gap-1 text-[10px] bg-background/80 px-2 py-0.5 rounded text-muted-foreground">
                      {cam.resolution} · {cam.fps}fps
                    </span>
                  </div>
                  <div className="absolute top-2 right-2">
                    <span className="w-2 h-2 rounded-full bg-success block animate-pulse" />
                  </div>
                  <div className="absolute inset-0 bg-primary/0 group-hover:bg-primary/5 transition-colors duration-500 flex items-center justify-center">
                    <Maximize2 className="w-6 h-6 text-foreground opacity-0 group-hover:opacity-50 transition-opacity duration-300" strokeWidth={1} />
                  </div>
                </>
              )}
            </div>

            {/* Info */}
            <div className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm text-foreground">{cam.name}</span>
                <StatusIndicator status={cam.status} />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground font-mono">{cam.ip}</span>
                <span className="text-xs text-muted-foreground">{cam.detections} detections</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default Cameras;
