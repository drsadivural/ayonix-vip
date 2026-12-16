/**
 * Gateways: the company's edge devices (AI boxes, NVRs and gateways). Add one
 * with a connection code, give it cameras from its own network, and choose
 * what it does with each camera's faces. The left panel's Devices tree links
 * here (?device=…, ?camera=…).
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useGateways, type Gateway } from "@/hooks/useGateways";
import { useCameras, type CameraRow } from "@/hooks/useCameras";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/contexts/AuthContext";
import { AddEdgeDeviceCard } from "@/components/edge/AddEdgeDeviceCard";
import { EdgeDevicesPanel } from "@/components/edge/EdgeDevicesPanel";
import { ScanCamerasDialog } from "@/components/edge/ScanCamerasDialog";
import { CameraEditorDialog } from "@/components/edge/CameraEditorDialog";

const GatewaysSettings = () => {
  const { currentTenant } = useTenant();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_settings");
  const { data: devices = [], isLoading } = useGateways();
  const { data: cameras = [] } = useCameras();
  const [params, setParams] = useSearchParams();
  const [scanning, setScanning] = useState<Gateway | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // From the Devices tree: open a camera, or show a device.
  const cameraParam = params.get("camera");
  const deviceParam = params.get("device");
  useEffect(() => {
    if (cameraParam) setEditingId(cameraParam);
  }, [cameraParam]);
  useEffect(() => {
    if (deviceParam) document.getElementById(`device-${deviceParam}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [deviceParam, devices.length]);

  const editing: CameraRow | null = useMemo(
    () => (editingId ? cameras.find((c) => c.id === editingId) ?? null : null),
    [editingId, cameras],
  );

  const closeEditor = () => {
    setEditingId(null);
    if (params.has("camera")) {
      params.delete("camera");
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Gateways</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">
          {currentTenant?.company_name} · AI boxes, NVRs and gateways: add them, give them cameras, and choose what each does
          with the faces
        </p>
      </div>

      {canManage && <AddEdgeDeviceCard />}

      <EdgeDevicesPanel
        devices={devices}
        cameras={cameras}
        isLoading={isLoading}
        highlight={deviceParam}
        canManage={canManage}
        onScan={setScanning}
        onEditCamera={(c) => setEditingId(c.id)}
      />

      <ScanCamerasDialog device={scanning} existing={cameras} onClose={() => setScanning(null)} />
      <CameraEditorDialog camera={canManage ? editing : null} devices={devices} onClose={closeEditor} />
    </div>
  );
};

export default GatewaysSettings;
