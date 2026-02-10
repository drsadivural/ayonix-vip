export type PlatformRole = "super_admin";
export type TenantRole = "tenant_admin" | "operator" | "viewer";
export type AppRole = PlatformRole | TenantRole;

export interface Tenant {
  id: string;
  name: string;
  plan: "starter" | "pro" | "business" | "enterprise";
  region: string;
  industry: string;
  status: "active" | "suspended" | "trial";
  createdAt: string;
  usage: TenantUsage;
}

export interface TenantUsage {
  camerasUsed: number;
  camerasMax: number;
  enrollmentsUsed: number;
  enrollmentsMax: number;
  eventsToday: number;
  eventsMaxDaily: number;
  retentionDays: number;
  storageMB: number;
  storageMaxMB: number;
}

export interface AppUser {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  platformRole?: PlatformRole;
  tenants: UserTenantMembership[];
}

export interface UserTenantMembership {
  tenantId: string;
  tenantName: string;
  role: TenantRole;
  plan: Tenant["plan"];
}

export interface PlanConfig {
  name: string;
  key: Tenant["plan"];
  price: number;
  cameras: number;
  enrollments: number;
  eventsDaily: number;
  retentionDays: number;
  storageMB: number;
  features: string[];
}

export const PLANS: PlanConfig[] = [
  {
    name: "Starter",
    key: "starter",
    price: 299,
    cameras: 8,
    enrollments: 500,
    eventsDaily: 5000,
    retentionDays: 30,
    storageMB: 5120,
    features: ["Basic detection", "Email alerts", "Standard support"],
  },
  {
    name: "Pro",
    key: "pro",
    price: 799,
    cameras: 32,
    enrollments: 5000,
    eventsDaily: 50000,
    retentionDays: 90,
    storageMB: 25600,
    features: ["Advanced matching", "Webhooks", "Priority support", "API access"],
  },
  {
    name: "Business",
    key: "business",
    price: 1999,
    cameras: 128,
    enrollments: 50000,
    eventsDaily: 500000,
    retentionDays: 365,
    storageMB: 102400,
    features: ["Team management", "Custom roles", "SLA", "Audit logs", "CSV export"],
  },
  {
    name: "Enterprise",
    key: "enterprise",
    price: -1,
    cameras: -1,
    enrollments: -1,
    eventsDaily: -1,
    retentionDays: -1,
    storageMB: -1,
    features: ["Unlimited everything", "SSO/SAML", "Dedicated retention", "IP allowlist", "Custom SLA", "On-prem option"],
  },
];

// Permission definitions
export type Permission =
  | "view_dashboard"
  | "manage_cameras"
  | "view_cameras"
  | "manage_enrollment"
  | "view_enrollment"
  | "run_verification"
  | "view_events"
  | "manage_settings"
  | "manage_users"
  | "manage_billing"
  | "manage_integrations"
  | "view_audit"
  | "admin_tenants"
  | "admin_platform";

export const ROLE_PERMISSIONS: Record<AppRole, Permission[]> = {
  super_admin: [
    "view_dashboard", "manage_cameras", "view_cameras", "manage_enrollment",
    "view_enrollment", "run_verification", "view_events", "manage_settings",
    "manage_users", "manage_billing", "manage_integrations", "view_audit",
    "admin_tenants", "admin_platform",
  ],
  tenant_admin: [
    "view_dashboard", "manage_cameras", "view_cameras", "manage_enrollment",
    "view_enrollment", "run_verification", "view_events", "manage_settings",
    "manage_users", "manage_billing", "manage_integrations", "view_audit",
  ],
  operator: [
    "view_dashboard", "view_cameras", "view_enrollment", "run_verification", "view_events",
  ],
  viewer: [
    "view_dashboard", "view_events",
  ],
};
