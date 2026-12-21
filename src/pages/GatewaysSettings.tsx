/**
 * Gateways: the company's edge devices (AI boxes, NVRs and gateways). Add one
 * by its address and login (this server installs the agent on it) or with a
 * connection code; give it cameras from its own network, checked first by a
 * snapshot; and choose what it does with each camera's faces. Devices and
 * cameras can be renamed, modified and removed. The left panel's Devices tree
 * links here (?device=…, ?camera=…).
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
import { CameraCheckDialog } from "@/components/edge/CameraCheck";
import { DeviceSettingsDialog, RemoveDeviceDialog } from "@/components/edge/DeviceDialogs";
import { AddNvrDialog } from "@/components/edge/AddNvrDialog";

const GatewaysSettings = () => {
  const { currentTenant } = useTenant();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_settings");
  const { data: devices = [], isLoading } = useGateways();
  const { data: cameras = [] } = useCameras();
  const [params, setParams] = useSearchParams();
  const [scanning, setScanning] = useState<Gateway | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modifying, setModifying] = useState<Gateway | null>(null);
  // Modify opened by a device's update icon: its agent is updated with the password.
  const [modifyForUpdate, setModifyForUpdate] = useState(false);
  const modify = (d: Gateway, forUpdate = false) => {
    setModifying(d);
    setModifyForUpdate(forUpdate);
  };
  const [removing, setRemoving] = useState<Gateway | null>(null);
  const [checking, setChecking] = useState<CameraRow | null>(null);
  const [addingNvr, setAddingNvr] = useState<Gateway | null>(null);
  // A device just added: its cameras open once the list has it.
  const [scanNext, setScanNext] = useState<string | null>(null);
  useEffect(() => {
    if (!scanNext) return;
    const d = devices.find((x) => x.id === scanNext);
    if (d) {
      setScanning(d);
      setScanNext(null);
    }
  }, [scanNext, devices]);

  // From the Devices tree: open a camera, or show a device.
  const cameraParam = params.get("camera");
  const deviceParam = params.get("device");
  useEffect(() => {
    if (cameraParam) setEditingId(cameraParam);
  }, [cameraParam]);
  useEffect(() => {
    if (deviceParam) document.getElementById(`device-${deviceParam}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [deviceParam, devices.length]);
  // From an update icon elsewhere (the Devices tree, the dashboard): the
  // device's agent cannot update itself, so Modify opens to update it.
  const updateParam = params.get("update");
  useEffect(() => {
    if (updateParam !== "1" || !deviceParam || !canManage) return;
    const d = devices.find((x) => x.id === deviceParam);
    if (!d) return;
    modify(d, true);
    params.delete("update");
    setParams(params, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateParam, deviceParam, devices, canManage]);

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

      {canManage && <AddEdgeDeviceCard onAddCameras={setScanNext} />}

      <EdgeDevicesPanel
        devices={devices}
        cameras={cameras}
        isLoading={isLoading}
        highlight={deviceParam}
        canManage={canManage}
        onScan={setScanning}
        onEditCamera={(c) => setEditingId(c.id)}
        onModify={(d) => modify(d)}
        onUpdateWithPassword={(d) => modify(d, true)}
        onRemove={setRemoving}
        onCheckCamera={setChecking}
        onAddNvr={setAddingNvr}
      />

      <ScanCamerasDialog device={scanning} existing={cameras} onClose={() => setScanning(null)} />
      <CameraEditorDialog camera={canManage ? editing : null} devices={devices} onClose={closeEditor} />
      <DeviceSettingsDialog device={canManage ? modifying : null} forUpdate={modifyForUpdate} onClose={() => setModifying(null)} />
      <RemoveDeviceDialog device={canManage ? removing : null} cameras={cameras} onClose={() => setRemoving(null)} />
      {canManage && addingNvr && <AddNvrDialog device={addingNvr} onClose={() => setAddingNvr(null)} />}
      <CameraCheckDialog
        camera={checking}
        device={checking ? devices.find((d) => d.id === checking.gateway_id) ?? null : null}
        onClose={() => setChecking(null)}
      />
    </div>
  );
};

export default GatewaysSettings;
