interface Props {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  className?: string;
}

export default function InputField({ label, value, onChange, placeholder, type = "text", className }: Props) {
  return (
    <div className={className}>
      <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">
        {label}
      </label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors"
      />
    </div>
  );
}
