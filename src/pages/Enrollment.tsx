import { useState } from "react";
import { Upload, Camera, User, Plus, Star, Shield, Eye, UserCheck } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";

const enrolledPersons = [
  { id: 1, name: "Dr. Sarah Chen", tag: "VIP", images: 5, enrolled: "2024-12-15" },
  { id: 2, name: "James Okoro", tag: "Employee", images: 3, enrolled: "2024-11-22" },
  { id: 3, name: "Elena Vasquez", tag: "Employee", images: 4, enrolled: "2024-10-30" },
  { id: 4, name: "Marcus Webb", tag: "Blacklist", images: 2, enrolled: "2025-01-08" },
  { id: 5, name: "Aisha Patel", tag: "Visitor", images: 1, enrolled: "2025-02-01" },
  { id: 6, name: "Director Li Wei", tag: "VIP", images: 6, enrolled: "2024-09-12" },
];

const tagStyles: Record<string, string> = {
  VIP: "bg-primary/20 text-primary",
  Employee: "bg-success/20 text-success",
  Blacklist: "bg-destructive/20 text-destructive",
  Visitor: "bg-muted text-muted-foreground",
};

const tagIcons: Record<string, React.ElementType> = {
  VIP: Star,
  Employee: UserCheck,
  Blacklist: Shield,
  Visitor: Eye,
};

const Enrollment = () => {
  const [showForm, setShowForm] = useState(false);
  const { t } = useI18n();

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">{t("enrollment.title")}</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">{enrolledPersons.length} {t("enrollment.registeredIdentities")}</p>
        </div>
        <button
          onClick={() => setShowForm(!showForm)}
          className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity"
        >
          <Plus className="w-4 h-4" strokeWidth={1.5} />
          {t("enrollment.enrollPerson")}
        </button>
      </div>

      {/* Enrollment Form */}
      {showForm && (
        <div className="glass-card rounded p-8 opacity-0 animate-fade-in space-y-6">
          <h3 className="font-display text-2xl text-foreground">{t("enrollment.newEnrollment")}</h3>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            {/* Left: Photo */}
            <div className="space-y-4">
              <div className="aspect-square max-w-[300px] bg-background border border-dashed border-border rounded flex flex-col items-center justify-center gap-3 cursor-pointer hover:border-primary/30 transition-colors">
                <Upload className="w-8 h-8 text-muted-foreground/40" strokeWidth={1} />
                <span className="text-sm text-muted-foreground">{t("enrollment.dropImage")}</span>
                <span className="text-xs text-muted-foreground/50">{t("enrollment.multipleRecommended")}</span>
              </div>
              <button className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
                <Camera className="w-4 h-4" strokeWidth={1.5} />
                {t("enrollment.captureFromCamera")}
              </button>
            </div>
            {/* Right: Fields */}
            <div className="space-y-5">
              <div>
                <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">{t("enrollment.fullName")}</label>
                <input className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors" />
              </div>
              <div>
                <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">{t("enrollment.idNumber")}</label>
                <input className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors" />
              </div>
              <div>
                <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">{t("enrollment.category")}</label>
                <div className="flex gap-2">
                  {["Employee", "VIP", "Visitor", "Blacklist"].map(tag => (
                    <button key={tag} className={`px-3 py-1.5 text-xs rounded border border-border hover:border-primary/30 transition-colors ${tagStyles[tag]}`}>
                      {tag}
                    </button>
                  ))}
                </div>
              </div>
              <button className="mt-4 px-6 py-3 bg-primary text-primary-foreground text-sm rounded hover:opacity-90 transition-opacity tracking-wide">
                {t("enrollment.registerIdentity")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Enrolled persons */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {enrolledPersons.map((person, i) => {
          const TagIcon = tagIcons[person.tag] || User;
          return (
            <div
              key={person.id}
              className="glass-card rounded p-5 flex gap-4 hover:border-primary/20 transition-all duration-500 cursor-pointer opacity-0 animate-fade-in"
              style={{ animationDelay: `${i * 80}ms` }}
            >
              <div className="w-16 h-16 rounded bg-background border border-border flex items-center justify-center flex-shrink-0">
                <User className="w-7 h-7 text-muted-foreground/30" strokeWidth={1} />
              </div>
              <div className="flex-1 min-w-0 space-y-1.5">
                <p className="text-sm text-foreground truncate">{person.name}</p>
                <div className="flex items-center gap-2">
                  <span className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded ${tagStyles[person.tag]}`}>
                    <TagIcon className="w-3 h-3" strokeWidth={1.5} />
                    {person.tag}
                  </span>
                  <span className="text-[10px] text-muted-foreground">{person.images} {t("enrollment.images")}</span>
                </div>
                <p className="text-[10px] text-muted-foreground">{t("enrollment.enrolled")} {person.enrolled}</p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default Enrollment;
