import { supabase } from "@/integrations/supabase/client";

async function invokeIntegrations(action: string, params: Record<string, unknown> = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Not authenticated");

  const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
  const resp = await fetch(
    `https://${projectId}.supabase.co/functions/v1/integrations-api`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ action, ...params }),
    }
  );
  const body = await resp.json();
  if (!resp.ok) throw new Error(body.error || "Request failed");
  return body;
}

// Service Types
export const listServiceTypes = () => invokeIntegrations("list_service_types");
export const listServiceConfigs = (tenantId?: string) => invokeIntegrations("list_service_configs", { tenant_id: tenantId });
export const upsertServiceConfig = (params: Record<string, unknown>) => invokeIntegrations("upsert_service_config", params);
export const deleteServiceConfig = (id: string) => invokeIntegrations("delete_service_config", { id });
export const testService = (id: string) => invokeIntegrations("test_service", { id });

// Webhooks
export const listWebhooks = (tenantId?: string) => invokeIntegrations("list_webhooks", { tenant_id: tenantId });
export const upsertWebhook = (params: Record<string, unknown>) => invokeIntegrations("upsert_webhook", params);
export const deleteWebhook = (id: string) => invokeIntegrations("delete_webhook", { id });
export const testWebhook = (id: string) => invokeIntegrations("test_webhook", { id });

// Tools
export const listTools = (tenantId?: string) => invokeIntegrations("list_tools", { tenant_id: tenantId });
export const toggleTool = (toolId: string, enabled: boolean, tenantId?: string) =>
  invokeIntegrations("toggle_tool", { tool_id: toolId, enabled, tenant_id: tenantId });

// Voice
export const getVoiceConfig = (tenantId?: string) => invokeIntegrations("get_voice_config", { tenant_id: tenantId });
export const upsertVoiceConfig = (params: Record<string, unknown>) => invokeIntegrations("upsert_voice_config", params);
export const deleteVoiceConfig = (id: string) => invokeIntegrations("delete_voice_config", { id });
export const testVoice = (id: string) => invokeIntegrations("test_voice", { id });

// Events
export const listEventSubscriptions = (serviceConfigId: string) =>
  invokeIntegrations("list_event_subscriptions", { service_config_id: serviceConfigId });
export const upsertEventSubscriptions = (serviceConfigId: string, events: Array<{ event_code: string; enabled: boolean }>) =>
  invokeIntegrations("upsert_event_subscriptions", { service_config_id: serviceConfigId, events });
