import { useState } from "react";
import { ChevronDown, ChevronRight, Shield, Zap, Scale } from "lucide-react";
import { RISK_PRESETS, type CalibrationConfig } from "@/types/pipeline";

type Section = "acquisition" | "detection" | "quality" | "alignment" | "embedding" | "template" | "matching" | "calibration";

const PipelineSettings = () => {
  const [openSection, setOpenSection] = useState<Section | null>("calibration");
  const [riskPreset, setRiskPreset] = useState<CalibrationConfig["riskPreset"]>("balanced");
  const toggle = (s: Section) => setOpenSection(openSection === s ? null : s);

  const SH = ({ id, title, sub }: { id: Section; title: string; sub: string }) => (
    <button onClick={() => toggle(id)} className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors">
      <div className="text-left">
        <p className="text-sm text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>
      </div>
      {openSection === id ? <ChevronDown className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} /> : <ChevronRight className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />}
    </button>
  );

  const Slider = ({ label, value, min, max, unit, step = 1 }: { label: string; value: number; min: number; max: number; unit: string; step?: number }) => {
    const [v, setV] = useState(value);
    const pct = ((v - min) / (max - min)) * 100;
    return (
      <div className="py-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm text-foreground">{label}</span>
          <span className="text-xs text-muted-foreground font-mono">{v}{unit}</span>
        </div>
        <input type="range" min={min} max={max} step={step} value={v} onChange={e => setV(Number(e.target.value))} className="w-full h-1 bg-muted rounded-full appearance-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary cursor-pointer" />
      </div>
    );
  };

  const Toggle = ({ label, defaultOn = false }: { label: string; defaultOn?: boolean }) => {
    const [on, setOn] = useState(defaultOn);
    return (
      <div className="flex items-center justify-between py-3">
        <span className="text-sm text-foreground">{label}</span>
        <button onClick={() => setOn(!on)} className={`w-10 h-5 rounded-full relative transition-colors ${on ? "bg-primary" : "bg-muted"}`}>
          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-foreground transition-transform ${on ? "left-5" : "left-0.5"}`} />
        </button>
      </div>
    );
  };

  const Select = ({ label, options, defaultVal }: { label: string; options: string[]; defaultVal: string }) => (
    <div className="py-3 flex items-center justify-between">
      <span className="text-sm text-foreground">{label}</span>
      <select defaultValue={defaultVal} className="bg-card border border-border rounded px-3 py-1.5 text-xs text-foreground focus:border-primary/50 focus:outline-none appearance-none">
        {options.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );

  const riskIcons = { high_security: Shield, balanced: Scale, high_convenience: Zap };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Pipeline Settings</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Face recognition pipeline configuration · Deterministic configs</p>
      </div>

      {/* Risk Presets */}
      <div>
        <p className="text-xs text-muted-foreground tracking-widest uppercase mb-4">Risk Profile</p>
        <div className="grid grid-cols-3 gap-4">
          {(Object.entries(RISK_PRESETS) as [CalibrationConfig["riskPreset"], typeof RISK_PRESETS["balanced"]][]).map(([key, preset]) => {
            const Icon = riskIcons[key];
            const active = riskPreset === key;
            return (
              <button
                key={key}
                onClick={() => setRiskPreset(key)}
                className={`glass-card rounded p-5 text-left transition-all ${active ? "border-primary" : "hover:border-primary/20"}`}
              >
                <Icon className={`w-5 h-5 mb-3 ${active ? "text-primary" : "text-muted-foreground"}`} strokeWidth={1.5} />
                <p className="text-sm text-foreground">{preset.label}</p>
                <p className="text-xs text-muted-foreground mt-1">{preset.desc}</p>
                <div className="mt-3 grid grid-cols-2 gap-2 text-[10px] text-muted-foreground">
                  <span>FAR: {preset.far}</span>
                  <span>FRR: {preset.frr}</span>
                  <span>1:1 thresh: {preset.verThresh}</span>
                  <span>1:N thresh: {preset.idThresh}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Pipeline stages accordion */}
      <div className="glass-card rounded overflow-hidden max-w-3xl opacity-0 animate-fade-in">
        <SH id="acquisition" title="Frame Acquisition" sub="RTSP/ONVIF ingest, FPS sampling, deduplication" />
        {openSection === "acquisition" && (
          <div className="px-6 py-4 border-b border-border/30">
            <Slider label="FPS Sampling Rate" value={5} min={1} max={10} unit=" fps" />
            <Slider label="Debounce Interval" value={500} min={100} max={5000} unit=" ms" step={100} />
            <Toggle label="Deduplicate track IDs" defaultOn />
          </div>
        )}

        <SH id="detection" title="Face Detection" sub="Model, thresholds, min face size, landmarks" />
        {openSection === "detection" && (
          <div className="px-6 py-4 border-b border-border/30">
            <Select label="Detection Model" options={["RetinaFace", "SCRFD", "YOLO-Face"]} defaultVal="SCRFD" />
            <Slider label="Confidence Threshold" value={0.65} min={0.1} max={1} unit="" step={0.01} />
            <Slider label="Min Face Size" value={40} min={16} max={200} unit=" px" />
            <Slider label="Max Faces Per Frame" value={20} min={1} max={100} unit="" />
            <Select label="Landmark Type" options={["5-point", "106-point"]} defaultVal="5-point" />
          </div>
        )}

        <SH id="quality" title="Quality Gates" sub="Pose, blur, occlusion, resolution thresholds" />
        {openSection === "quality" && (
          <div className="px-6 py-4 border-b border-border/30">
            <Toggle label="Quality gating enabled" defaultOn />
            <Slider label="Min Quality Score" value={45} min={0} max={100} unit="" />
            <Slider label="Max Yaw" value={30} min={5} max={90} unit="°" />
            <Slider label="Max Pitch" value={25} min={5} max={90} unit="°" />
            <Slider label="Max Roll" value={20} min={5} max={90} unit="°" />
            <Slider label="Max Blur" value={0.4} min={0} max={1} unit="" step={0.05} />
            <Slider label="Min Illumination" value={0.3} min={0} max={1} unit="" step={0.05} />
            <Slider label="Max Occlusion" value={0.3} min={0} max={1} unit="" step={0.05} />
            <Slider label="Min Interocular Distance" value={30} min={10} max={100} unit=" px" />
            <Slider label="Min Crop Margin" value={0.15} min={0} max={0.5} unit="" step={0.05} />
          </div>
        )}

        <SH id="alignment" title="Alignment & Normalization" sub="Landmark alignment, output size, photometric norm" />
        {openSection === "alignment" && (
          <div className="px-6 py-4 border-b border-border/30">
            <Select label="Alignment Method" options={["landmark_affine", "similarity_transform"]} defaultVal="landmark_affine" />
            <Select label="Output Size" options={["112×112", "160×160", "224×224"]} defaultVal="112×112" />
            <Toggle label="Photometric normalization" />
            <Toggle label="Deterministic mode" defaultOn />
          </div>
        )}

        <SH id="embedding" title="Embedding Extraction" sub="Model, runtime, batch size, device" />
        {openSection === "embedding" && (
          <div className="px-6 py-4 border-b border-border/30">
            <Select label="Runtime" options={["ONNX", "TensorRT"]} defaultVal="ONNX" />
            <Select label="Device" options={["CPU", "GPU"]} defaultVal="GPU" />
            <Slider label="Batch Size" value={16} min={1} max={64} unit="" />
            <div className="py-3 flex items-center justify-between">
              <span className="text-sm text-foreground">Embedding Dimension</span>
              <span className="text-xs text-muted-foreground font-mono">512</span>
            </div>
          </div>
        )}

        <SH id="template" title="Template Builder" sub="Enrollment policy, dedup, top-K selection" />
        {openSection === "template" && (
          <div className="px-6 py-4 border-b border-border/30">
            <Slider label="Min Images per Template" value={3} min={1} max={20} unit="" />
            <Slider label="Max Images per Template" value={10} min={3} max={50} unit="" />
            <Slider label="Top-K Best Quality" value={5} min={1} max={20} unit="" />
            <Slider label="Deduplicate Similarity Threshold" value={0.92} min={0.5} max={1} unit="" step={0.01} />
            <Select label="Update Policy" options={["Manual", "Auto Append", "Auto Replace"]} defaultVal="Manual" />
          </div>
        )}

        <SH id="matching" title="Matching (1:1 & 1:N)" sub="Verification and identification settings" />
        {openSection === "matching" && (
          <div className="px-6 py-4 border-b border-border/30">
            <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-2">1:1 Verification</p>
            <Select label="Similarity Metric" options={["Cosine", "Euclidean"]} defaultVal="Cosine" />
            <Slider label="Verification Threshold" value={RISK_PRESETS[riskPreset].verThresh} min={0.2} max={0.95} unit="" step={0.01} />
            <Toggle label="Calibrated scoring" defaultOn />
            <div className="border-t border-border/30 my-3" />
            <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-2">1:N Identification</p>
            <Slider label="Top-K Results" value={5} min={1} max={50} unit="" />
            <Slider label="Open-Set Threshold" value={RISK_PRESETS[riskPreset].idThresh} min={0.2} max={0.95} unit="" step={0.01} />
            <Select label="Similarity Metric" options={["Cosine", "Euclidean"]} defaultVal="Cosine" />
          </div>
        )}

        <SH id="calibration" title="Score Calibration" sub="FAR/FRR targets, threshold tuning" />
        {openSection === "calibration" && (
          <div className="px-6 py-4">
            <Slider label="Target FAR" value={RISK_PRESETS[riskPreset].far * 10000} min={1} max={1000} unit=" ×10⁻⁴" />
            <Slider label="Target FRR" value={RISK_PRESETS[riskPreset].frr * 100} min={0.1} max={10} unit="%" step={0.1} />
            <Slider label="1:1 Verification Threshold" value={RISK_PRESETS[riskPreset].verThresh} min={0.2} max={0.95} unit="" step={0.01} />
            <Slider label="1:N Identification Threshold" value={RISK_PRESETS[riskPreset].idThresh} min={0.2} max={0.95} unit="" step={0.01} />
          </div>
        )}
      </div>

      {/* Save */}
      <div className="flex gap-3">
        <button className="px-6 py-2.5 bg-primary text-primary-foreground text-sm rounded hover:opacity-90 transition-opacity tracking-wide">
          Save Configuration
        </button>
        <button className="px-6 py-2.5 border border-border text-foreground text-sm rounded hover:bg-accent transition-colors">
          Export Config JSON
        </button>
      </div>
    </div>
  );
};

export default PipelineSettings;
