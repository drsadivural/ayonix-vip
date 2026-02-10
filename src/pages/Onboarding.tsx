import { useState } from "react";
import { Building2, CreditCard, Users, Camera, UserPlus, Rocket, Check, ArrowRight, ArrowLeft } from "lucide-react";
import { PLANS } from "@/types/tenant";
import { useNavigate } from "react-router-dom";

const steps = [
  { title: "Create Organization", icon: Building2 },
  { title: "Choose Plan", icon: CreditCard },
  { title: "Invite Team", icon: Users },
  { title: "Connect Cameras", icon: Camera },
  { title: "Enroll People", icon: UserPlus },
  { title: "Go Live", icon: Rocket },
];

const Onboarding = () => {
  const [step, setStep] = useState(0);
  const [orgName, setOrgName] = useState("");
  const [region, setRegion] = useState("");
  const [industry, setIndustry] = useState("");
  const [selectedPlan, setSelectedPlan] = useState("pro");
  const navigate = useNavigate();

  const next = () => step < steps.length - 1 && setStep(step + 1);
  const prev = () => step > 0 && setStep(step - 1);

  return (
    <div className="min-h-screen bg-background flex">
      {/* Left: Progress */}
      <div className="w-80 bg-surface border-r border-border p-8 flex flex-col">
        <div className="mb-10">
          <h2 className="font-display text-2xl text-foreground tracking-wide">Setup</h2>
          <p className="text-xs text-muted-foreground mt-1 tracking-wide">Configure your organization</p>
        </div>
        <div className="space-y-1 flex-1">
          {steps.map((s, i) => (
            <div
              key={i}
              className={`flex items-center gap-3 px-4 py-3 rounded transition-all ${
                i === step ? "bg-accent text-foreground" : i < step ? "text-primary" : "text-muted-foreground"
              }`}
            >
              <div className={`w-6 h-6 rounded-full border flex items-center justify-center text-xs ${
                i < step ? "bg-primary border-primary text-primary-foreground" : i === step ? "border-foreground" : "border-muted-foreground"
              }`}>
                {i < step ? <Check className="w-3 h-3" /> : i + 1}
              </div>
              <span className="text-sm">{s.title}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Right: Content */}
      <div className="flex-1 flex items-center justify-center p-12">
        <div className="w-full max-w-2xl animate-fade-in" key={step}>
          {step === 0 && (
            <div className="space-y-8">
              <div>
                <h1 className="text-4xl font-display text-foreground">Create Your Organization</h1>
                <p className="text-sm text-muted-foreground mt-2">Tell us about your company</p>
              </div>
              <div className="space-y-5">
                <div>
                  <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Company Name</label>
                  <input value={orgName} onChange={(e) => setOrgName(e.target.value)} className="w-full bg-card border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors" placeholder="Acme Corporation" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Region</label>
                    <select value={region} onChange={(e) => setRegion(e.target.value)} className="w-full bg-card border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors appearance-none">
                      <option value="">Select…</option>
                      <option>US-East</option><option>US-West</option><option>EU-West</option><option>APAC</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Industry</label>
                    <select value={industry} onChange={(e) => setIndustry(e.target.value)} className="w-full bg-card border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors appearance-none">
                      <option value="">Select…</option>
                      <option>Finance</option><option>Government</option><option>Healthcare</option><option>Retail</option><option>Transportation</option><option>Other</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-8">
              <div>
                <h1 className="text-4xl font-display text-foreground">Choose Your Plan</h1>
                <p className="text-sm text-muted-foreground mt-2">Scale as you grow</p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                {PLANS.map((plan) => (
                  <button
                    key={plan.key}
                    onClick={() => setSelectedPlan(plan.key)}
                    className={`text-left p-5 rounded border transition-all ${
                      selectedPlan === plan.key ? "border-primary bg-primary/5" : "border-border bg-card hover:border-primary/30"
                    }`}
                  >
                    <p className="text-sm text-foreground font-display text-lg">{plan.name}</p>
                    <p className="text-2xl font-display text-foreground mt-2">
                      {plan.price === -1 ? "Custom" : `$${plan.price}`}
                      {plan.price > 0 && <span className="text-xs text-muted-foreground">/mo</span>}
                    </p>
                    <ul className="mt-4 space-y-1.5">
                      {plan.features.slice(0, 3).map((f) => (
                        <li key={f} className="text-xs text-muted-foreground flex items-center gap-1.5">
                          <Check className="w-3 h-3 text-primary" strokeWidth={1.5} />{f}
                        </li>
                      ))}
                    </ul>
                    <p className="text-[10px] text-muted-foreground mt-3">
                      {plan.cameras === -1 ? "Unlimited" : plan.cameras} cameras · {plan.enrollments === -1 ? "∞" : plan.enrollments.toLocaleString()} identities
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-8">
              <div>
                <h1 className="text-4xl font-display text-foreground">Invite Your Team</h1>
                <p className="text-sm text-muted-foreground mt-2">Add team members by email</p>
              </div>
              <div className="space-y-4">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="flex gap-3">
                    <input className="flex-1 bg-card border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none" placeholder="colleague@company.com" />
                    <select className="bg-card border border-border rounded px-3 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none appearance-none w-36">
                      <option>Admin</option><option>Operator</option><option>Viewer</option>
                    </select>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">You can always invite more later</p>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-8">
              <div>
                <h1 className="text-4xl font-display text-foreground">Connect Cameras</h1>
                <p className="text-sm text-muted-foreground mt-2">Auto-discover or manually add IP cameras</p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <button className="p-6 rounded border border-border bg-card hover:border-primary/30 transition-colors text-left">
                  <Camera className="w-6 h-6 text-muted-foreground mb-3" strokeWidth={1} />
                  <p className="text-sm text-foreground">ONVIF Auto-Scan</p>
                  <p className="text-xs text-muted-foreground mt-1">Discover cameras on your network</p>
                </button>
                <button className="p-6 rounded border border-border bg-card hover:border-primary/30 transition-colors text-left">
                  <Camera className="w-6 h-6 text-muted-foreground mb-3" strokeWidth={1} />
                  <p className="text-sm text-foreground">Manual RTSP</p>
                  <p className="text-xs text-muted-foreground mt-1">Enter stream URL and credentials</p>
                </button>
              </div>
              <p className="text-xs text-muted-foreground">You can add cameras later from the Cameras page</p>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-8">
              <div>
                <h1 className="text-4xl font-display text-foreground">Enroll People</h1>
                <p className="text-sm text-muted-foreground mt-2">Start building your identity database</p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <button className="p-6 rounded border border-dashed border-border bg-card hover:border-primary/30 transition-colors text-center">
                  <UserPlus className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3" strokeWidth={1} />
                  <p className="text-sm text-foreground">Upload Photos</p>
                  <p className="text-xs text-muted-foreground mt-1">Drag & drop face images</p>
                </button>
                <button className="p-6 rounded border border-dashed border-border bg-card hover:border-primary/30 transition-colors text-center">
                  <Camera className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3" strokeWidth={1} />
                  <p className="text-sm text-foreground">Capture Live</p>
                  <p className="text-xs text-muted-foreground mt-1">Use connected camera</p>
                </button>
              </div>
              <p className="text-xs text-muted-foreground">Enrollment can continue after setup</p>
            </div>
          )}

          {step === 5 && (
            <div className="space-y-8 text-center">
              <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/30 flex items-center justify-center mx-auto">
                <Rocket className="w-8 h-8 text-primary" strokeWidth={1} />
              </div>
              <div>
                <h1 className="text-4xl font-display text-foreground">You're Ready</h1>
                <p className="text-sm text-muted-foreground mt-2">Your organization is configured. Start monitoring.</p>
              </div>
              <button
                onClick={() => navigate("/")}
                className="px-8 py-3 bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity tracking-widest uppercase text-sm"
              >
                Launch Dashboard
              </button>
            </div>
          )}

          {/* Navigation */}
          {step < 5 && (
            <div className="flex items-center justify-between mt-12">
              <button
                onClick={prev}
                disabled={step === 0}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors disabled:opacity-30"
              >
                <ArrowLeft className="w-4 h-4" strokeWidth={1.5} />Back
              </button>
              <button
                onClick={next}
                className="flex items-center gap-2 px-6 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity"
              >
                Continue<ArrowRight className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Onboarding;
