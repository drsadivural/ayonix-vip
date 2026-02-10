import { useState } from "react";
import { User, Camera, Upload, ArrowRight, Check, X } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";

const Verification = () => {
  const [result, setResult] = useState<"match" | "no-match" | null>(null);
  const [verifying, setVerifying] = useState(false);
  const { t } = useI18n();

  const handleVerify = () => { setVerifying(true); setResult(null); setTimeout(() => { setResult("match"); setVerifying(false); }, 2000); };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">{t("verification.title")}</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">{t("verification.subtitle")}</p>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_80px_1fr] gap-6 items-center">
        <div className="glass-card rounded p-6 space-y-4 opacity-0 animate-fade-in" style={{ animationDelay: "100ms" }}>
          <p className="text-xs text-muted-foreground tracking-widest uppercase">{t("verification.reference")}</p>
          <div className="aspect-[3/4] max-w-[280px] mx-auto bg-background border border-border rounded flex items-center justify-center"><User className="w-16 h-16 text-muted-foreground/20" strokeWidth={1} /></div>
          <div className="text-center space-y-1"><p className="text-sm text-foreground">{t("verification.selectPerson")}</p><p className="text-xs text-muted-foreground">{t("verification.chooseFromDb")}</p></div>
          <select className="w-full bg-background border border-border rounded px-4 py-2.5 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors appearance-none">
            <option value="">{t("verification.selectIdentity")}</option>
            <option value="1">Dr. Sarah Chen</option><option value="2">James Okoro</option><option value="3">Elena Vasquez</option><option value="4">Director Li Wei</option>
          </select>
        </div>
        <div className="flex flex-col items-center gap-4 opacity-0 animate-fade-in" style={{ animationDelay: "200ms" }}>
          <div className={`w-12 h-12 rounded-full border flex items-center justify-center transition-all duration-500 ${result === "match" ? "border-success bg-success/10" : result === "no-match" ? "border-destructive bg-destructive/10" : "border-border"}`}>
            {result === "match" ? <Check className="w-5 h-5 text-success" strokeWidth={1.5} /> : result === "no-match" ? <X className="w-5 h-5 text-destructive" strokeWidth={1.5} /> : <ArrowRight className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />}
          </div>
          {result === "match" && <div className="text-center"><p className="text-sm text-success font-display">{t("verification.match")}</p><p className="text-xs text-muted-foreground">98.7%</p></div>}
        </div>
        <div className="glass-card rounded p-6 space-y-4 opacity-0 animate-fade-in" style={{ animationDelay: "300ms" }}>
          <p className="text-xs text-muted-foreground tracking-widest uppercase">{t("verification.verifyAgainst")}</p>
          <div className="aspect-[3/4] max-w-[280px] mx-auto bg-background border border-dashed border-border rounded flex flex-col items-center justify-center gap-3"><Upload className="w-10 h-10 text-muted-foreground/20" strokeWidth={1} /><span className="text-sm text-muted-foreground">{t("verification.uploadOrCapture")}</span></div>
          <div className="flex gap-3">
            <button className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-sm border border-border rounded text-foreground hover:bg-accent transition-colors"><Upload className="w-4 h-4" strokeWidth={1.5} />{t("verification.upload")}</button>
            <button className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-sm border border-border rounded text-foreground hover:bg-accent transition-colors"><Camera className="w-4 h-4" strokeWidth={1.5} />{t("verification.camera")}</button>
          </div>
        </div>
      </div>
      <div className="flex justify-center opacity-0 animate-fade-in" style={{ animationDelay: "400ms" }}>
        <button onClick={handleVerify} disabled={verifying} className="px-10 py-3 bg-primary text-primary-foreground rounded hover:opacity-90 transition-all tracking-widest uppercase text-sm font-body disabled:opacity-50">{verifying ? t("verification.analyzing") : t("verification.verifyIdentity")}</button>
      </div>
    </div>
  );
};

export default Verification;
