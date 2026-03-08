export type PlatformRole = "super_admin";
export type TenantRole = "tenant_admin" | "operator" | "viewer";
export type AppRole = PlatformRole | TenantRole;

export interface Tenant {
  id: string;
  name: string;
  plan: "trial" | "starter" | "pro" | "business" | "enterprise";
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
    name: "Trial",
    key: "trial" as any,
    price: 0,
    cameras: 1,
    enrollments: 10,
    eventsDaily: 100,
    retentionDays: 14,
    storageMB: 0,
    features: ["Basic detection", "Basic matching", "14-day validity"],
  },
  {
    name: "Starter",
    key: "starter",
    price: 299,
    cameras: 4,
    enrollments: 100,
    eventsDaily: 1000,
    retentionDays: 30,
    storageMB: 0,
    features: ["Basic detection", "Email alerts", "3 tools"],
  },
  {
    name: "Pro",
    key: "pro",
    price: 799,
    cameras: 16,
    enrollments: 1000,
    eventsDaily: 10000,
    retentionDays: 90,
    storageMB: 1024,
    features: ["Advanced matching", "Webhooks", "Priority support", "10 tools"],
  },
  {
    name: "Business",
    key: "business",
    price: 1299,
    cameras: 32,
    enrollments: 10000,
    eventsDaily: 100000,
    retentionDays: 180,
    storageMB: 10240,
    features: ["20 tools", "Voice control", "Agentic AI", "Events by LLM"],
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
    features: ["Unlimited everything", "SSO/SAML", "On-prem database", "Custom SLA"],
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
