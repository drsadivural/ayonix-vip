import { useAuth } from "@/contexts/AuthContext";
import type { Permission } from "@/contexts/AuthContext";

interface RBACGuardProps {
  permission: Permission;
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

export function RBACGuard({ permission, children, fallback }: RBACGuardProps) {
  const { hasPermission } = useAuth();
  if (!hasPermission(permission)) {
    return fallback ? <>{fallback}</> : null;
  }
  return <>{children}</>;
}

export function AccessDenied() {
  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <div className="text-center space-y-4">
        <h1 className="text-3xl font-display text-foreground">Access Restricted</h1>
        <p className="text-sm text-muted-foreground tracking-wide">
          You do not have permission to view this section.
        </p>
      </div>
    </div>
  );
}
