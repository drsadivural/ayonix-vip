export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.1"
  }
  public: {
    Tables: {
      admin_audit_logs: {
        Row: {
          action: string
          actor_email: string
          actor_id: string
          actor_role: string
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          ip_address: string | null
          new_value: Json | null
          old_value: Json | null
          tenant_context: string | null
        }
        Insert: {
          action: string
          actor_email?: string
          actor_id: string
          actor_role?: string
          created_at?: string
          entity_id?: string
          entity_type: string
          id?: string
          ip_address?: string | null
          new_value?: Json | null
          old_value?: Json | null
          tenant_context?: string | null
        }
        Update: {
          action?: string
          actor_email?: string
          actor_id?: string
          actor_role?: string
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          ip_address?: string | null
          new_value?: Json | null
          old_value?: Json | null
          tenant_context?: string | null
        }
        Relationships: []
      }
      billing_event_logs: {
        Row: {
          created_at: string
          created_by: string | null
          event_type: string
          id: string
          metadata_json: Json | null
          new_plan_code: string | null
          new_status: string | null
          old_plan_code: string | null
          old_status: string | null
          subscription_id: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          event_type: string
          id?: string
          metadata_json?: Json | null
          new_plan_code?: string | null
          new_status?: string | null
          old_plan_code?: string | null
          old_status?: string | null
          subscription_id?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          event_type?: string
          id?: string
          metadata_json?: Json | null
          new_plan_code?: string | null
          new_status?: string | null
          old_plan_code?: string | null
          old_status?: string | null
          subscription_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "billing_event_logs_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "tenant_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      billing_plans: {
        Row: {
          active: boolean
          billing_type: string
          camera_limit: number | null
          code: string
          created_at: string
          currency: string
          daily_event_limit: number | null
          display_order: number
          features: Json
          id: string
          identity_limit: number | null
          name: string
          price_monthly: number | null
          retention_days: number | null
          storage_limit_mb: number | null
          tools_limit: number | null
          updated_at: string
          valid_days_max: number | null
        }
        Insert: {
          active?: boolean
          billing_type?: string
          camera_limit?: number | null
          code: string
          created_at?: string
          currency?: string
          daily_event_limit?: number | null
          display_order?: number
          features?: Json
          id?: string
          identity_limit?: number | null
          name: string
          price_monthly?: number | null
          retention_days?: number | null
          storage_limit_mb?: number | null
          tools_limit?: number | null
          updated_at?: string
          valid_days_max?: number | null
        }
        Update: {
          active?: boolean
          billing_type?: string
          camera_limit?: number | null
          code?: string
          created_at?: string
          currency?: string
          daily_event_limit?: number | null
          display_order?: number
          features?: Json
          id?: string
          identity_limit?: number | null
          name?: string
          price_monthly?: number | null
          retention_days?: number | null
          storage_limit_mb?: number | null
          tools_limit?: number | null
          updated_at?: string
          valid_days_max?: number | null
        }
        Relationships: []
      }
      billing_provider_plan_map: {
        Row: {
          active: boolean
          created_at: string
          id: string
          internal_plan_code: string
          provider: string
          provider_price_id: string | null
          provider_product_id: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          internal_plan_code: string
          provider: string
          provider_price_id?: string | null
          provider_product_id?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          internal_plan_code?: string
          provider?: string
          provider_price_id?: string | null
          provider_product_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      billing_webhook_events: {
        Row: {
          created_at: string
          event_id: string
          event_type: string
          id: string
          payload_hash: string | null
          processed: boolean
          processed_at: string | null
          provider: string
          subscription_id: string | null
          tenant_id: string | null
        }
        Insert: {
          created_at?: string
          event_id: string
          event_type: string
          id?: string
          payload_hash?: string | null
          processed?: boolean
          processed_at?: string | null
          provider: string
          subscription_id?: string | null
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          event_id?: string
          event_type?: string
          id?: string
          payload_hash?: string | null
          processed?: boolean
          processed_at?: string | null
          provider?: string
          subscription_id?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "billing_webhook_events_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "tenant_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      camera_change_audit: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string | null
          camera_id: string
          created_at: string
          field_name: string | null
          id: string
          metadata: Json
          new_value: string | null
          old_value: string | null
          source: string
          tenant_id: string
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id?: string | null
          camera_id: string
          created_at?: string
          field_name?: string | null
          id?: string
          metadata?: Json
          new_value?: string | null
          old_value?: string | null
          source?: string
          tenant_id: string
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string | null
          camera_id?: string
          created_at?: string
          field_name?: string | null
          id?: string
          metadata?: Json
          new_value?: string | null
          old_value?: string | null
          source?: string
          tenant_id?: string
        }
        Relationships: []
      }
      camera_ip_change_events: {
        Row: {
          camera_id: string
          detected_at: string
          gateway_id: string | null
          id: string
          matched_by: string
          metadata: Json
          new_ip: string
          old_ip: string
          resolution: string | null
          resolved_at: string | null
          resolved_by: string | null
          tenant_id: string
        }
        Insert: {
          camera_id: string
          detected_at?: string
          gateway_id?: string | null
          id?: string
          matched_by?: string
          metadata?: Json
          new_ip: string
          old_ip: string
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          tenant_id: string
        }
        Update: {
          camera_id?: string
          detected_at?: string
          gateway_id?: string | null
          id?: string
          matched_by?: string
          metadata?: Json
          new_ip?: string
          old_ip?: string
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      camera_stream_sessions: {
        Row: {
          bitrate_kbps: number | null
          camera_id: string
          codec: string | null
          do_id: string | null
          failover_stage: string
          fps: number | null
          gateway_id: string
          id: string
          last_frame_at: string | null
          metadata: Json
          quality: string
          ref_count: number
          resolution: string | null
          started_at: string
          status: string
          stopped_at: string | null
          tenant_id: string
          transport: string | null
        }
        Insert: {
          bitrate_kbps?: number | null
          camera_id: string
          codec?: string | null
          do_id?: string | null
          failover_stage?: string
          fps?: number | null
          gateway_id: string
          id?: string
          last_frame_at?: string | null
          metadata?: Json
          quality?: string
          ref_count?: number
          resolution?: string | null
          started_at?: string
          status?: string
          stopped_at?: string | null
          tenant_id: string
          transport?: string | null
        }
        Update: {
          bitrate_kbps?: number | null
          camera_id?: string
          codec?: string | null
          do_id?: string | null
          failover_stage?: string
          fps?: number | null
          gateway_id?: string
          id?: string
          last_frame_at?: string | null
          metadata?: Json
          quality?: string
          ref_count?: number
          resolution?: string | null
          started_at?: string
          status?: string
          stopped_at?: string | null
          tenant_id?: string
          transport?: string | null
        }
        Relationships: []
      }
      cameras: {
        Row: {
          channel_number: number | null
          created_at: string
          discovered_ip: string | null
          discovered_ip_at: string | null
          firmware: string | null
          fps: number | null
          gateway_id: string | null
          id: string
          ip: string | null
          kind: string
          last_seen_at: string | null
          mac: string | null
          model: string | null
          name: string
          onvif_password: string | null
          onvif_username: string | null
          parent_camera_id: string | null
          port: number | null
          resolution: string | null
          rtsp_url: string | null
          serial: string | null
          status: Database["public"]["Enums"]["camera_status"]
          substream_url: string | null
          tenant_id: string
          type: Database["public"]["Enums"]["camera_type"]
          updated_at: string
          vendor: string | null
          xaddr: string | null
        }
        Insert: {
          channel_number?: number | null
          created_at?: string
          discovered_ip?: string | null
          discovered_ip_at?: string | null
          firmware?: string | null
          fps?: number | null
          gateway_id?: string | null
          id?: string
          ip?: string | null
          kind?: string
          last_seen_at?: string | null
          mac?: string | null
          model?: string | null
          name: string
          onvif_password?: string | null
          onvif_username?: string | null
          parent_camera_id?: string | null
          port?: number | null
          resolution?: string | null
          rtsp_url?: string | null
          serial?: string | null
          status?: Database["public"]["Enums"]["camera_status"]
          substream_url?: string | null
          tenant_id: string
          type?: Database["public"]["Enums"]["camera_type"]
          updated_at?: string
          vendor?: string | null
          xaddr?: string | null
        }
        Update: {
          channel_number?: number | null
          created_at?: string
          discovered_ip?: string | null
          discovered_ip_at?: string | null
          firmware?: string | null
          fps?: number | null
          gateway_id?: string | null
          id?: string
          ip?: string | null
          kind?: string
          last_seen_at?: string | null
          mac?: string | null
          model?: string | null
          name?: string
          onvif_password?: string | null
          onvif_username?: string | null
          parent_camera_id?: string | null
          port?: number | null
          resolution?: string | null
          rtsp_url?: string | null
          serial?: string | null
          status?: Database["public"]["Enums"]["camera_status"]
          substream_url?: string | null
          tenant_id?: string
          type?: Database["public"]["Enums"]["camera_type"]
          updated_at?: string
          vendor?: string | null
          xaddr?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cameras_gateway_id_fkey"
            columns: ["gateway_id"]
            isOneToOne: false
            referencedRelation: "gateways"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cameras_parent_fk"
            columns: ["parent_camera_id"]
            isOneToOne: false
            referencedRelation: "cameras"
            referencedColumns: ["id"]
          },
        ]
      }
      enrollment_images: {
        Row: {
          camera_id: string | null
          created_at: string
          id: string
          image_url: string
          person_id: string
          quality_score: number | null
          source: Database["public"]["Enums"]["enrollment_source"]
          tenant_id: string
        }
        Insert: {
          camera_id?: string | null
          created_at?: string
          id?: string
          image_url: string
          person_id: string
          quality_score?: number | null
          source?: Database["public"]["Enums"]["enrollment_source"]
          tenant_id: string
        }
        Update: {
          camera_id?: string | null
          created_at?: string
          id?: string
          image_url?: string
          person_id?: string
          quality_score?: number | null
          source?: Database["public"]["Enums"]["enrollment_source"]
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "enrollment_images_camera_id_fkey"
            columns: ["camera_id"]
            isOneToOne: false
            referencedRelation: "cameras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollment_images_person_id_fkey"
            columns: ["person_id"]
            isOneToOne: false
            referencedRelation: "persons"
            referencedColumns: ["id"]
          },
        ]
      }
      event_logs: {
        Row: {
          camera_id: string | null
          created_at: string
          details: Json | null
          event_type: string
          id: string
          person_id: string | null
          tenant_id: string
        }
        Insert: {
          camera_id?: string | null
          created_at?: string
          details?: Json | null
          event_type: string
          id?: string
          person_id?: string | null
          tenant_id: string
        }
        Update: {
          camera_id?: string | null
          created_at?: string
          details?: Json | null
          event_type?: string
          id?: string
          person_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "event_logs_camera_id_fkey"
            columns: ["camera_id"]
            isOneToOne: false
            referencedRelation: "cameras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "event_logs_person_id_fkey"
            columns: ["person_id"]
            isOneToOne: false
            referencedRelation: "persons"
            referencedColumns: ["id"]
          },
        ]
      }
      external_service_configs: {
        Row: {
          config_json: Json
          created_at: string
          created_by: string | null
          id: string
          service_type_id: string
          status: string
          tenant_id: string | null
          title: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          config_json?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          service_type_id: string
          status?: string
          tenant_id?: string | null
          title: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          config_json?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          service_type_id?: string
          status?: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "external_service_configs_service_type_id_fkey"
            columns: ["service_type_id"]
            isOneToOne: false
            referencedRelation: "external_service_types"
            referencedColumns: ["id"]
          },
        ]
      }
      external_service_types: {
        Row: {
          active: boolean
          built_in: boolean
          category: string
          code: string
          config_schema: Json | null
          created_at: string
          icon_name: string | null
          id: string
          name: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          built_in?: boolean
          category?: string
          code: string
          config_schema?: Json | null
          created_at?: string
          icon_name?: string | null
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          built_in?: boolean
          category?: string
          code?: string
          config_schema?: Json | null
          created_at?: string
          icon_name?: string | null
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      face_embeddings: {
        Row: {
          created_at: string
          embedding: number[] | null
          enrollment_image_id: string | null
          id: string
          model_version: string | null
          person_id: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          embedding?: number[] | null
          enrollment_image_id?: string | null
          id?: string
          model_version?: string | null
          person_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          embedding?: number[] | null
          enrollment_image_id?: string | null
          id?: string
          model_version?: string | null
          person_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "face_embeddings_enrollment_image_fkey"
            columns: ["enrollment_image_id", "person_id"]
            isOneToOne: false
            referencedRelation: "enrollment_images"
            referencedColumns: ["id", "person_id"]
          },
          {
            foreignKeyName: "face_embeddings_person_id_fkey"
            columns: ["person_id"]
            isOneToOne: false
            referencedRelation: "persons"
            referencedColumns: ["id"]
          },
        ]
      }
      gateway_commands: {
        Row: {
          command_type: string
          created_at: string
          error: string | null
          gateway_id: string
          id: string
          params: Json
          result: Json | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          command_type: string
          created_at?: string
          error?: string | null
          gateway_id: string
          id?: string
          params?: Json
          result?: Json | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          command_type?: string
          created_at?: string
          error?: string | null
          gateway_id?: string
          id?: string
          params?: Json
          result?: Json | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "gateway_commands_gateway_id_fkey"
            columns: ["gateway_id"]
            isOneToOne: false
            referencedRelation: "gateways"
            referencedColumns: ["id"]
          },
        ]
      }
      gateway_heartbeats: {
        Row: {
          active_streams: number
          active_viewers: number
          cpu_percent: number | null
          created_at: string
          gateway_id: string
          id: string
          memory_percent: number | null
          metrics: Json
          tenant_id: string
          version: string | null
        }
        Insert: {
          active_streams?: number
          active_viewers?: number
          cpu_percent?: number | null
          created_at?: string
          gateway_id: string
          id?: string
          memory_percent?: number | null
          metrics?: Json
          tenant_id: string
          version?: string | null
        }
        Update: {
          active_streams?: number
          active_viewers?: number
          cpu_percent?: number | null
          created_at?: string
          gateway_id?: string
          id?: string
          memory_percent?: number | null
          metrics?: Json
          tenant_id?: string
          version?: string | null
        }
        Relationships: []
      }
      gateway_releases: {
        Row: {
          created_at: string
          id: string
          is_latest: boolean
          linux_filename: string | null
          linux_sha256: string | null
          linux_url: string | null
          macos_filename: string | null
          macos_sha256: string | null
          macos_url: string | null
          release_notes_url: string | null
          version: string
          windows_filename: string | null
          windows_sha256: string | null
          windows_url: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          is_latest?: boolean
          linux_filename?: string | null
          linux_sha256?: string | null
          linux_url?: string | null
          macos_filename?: string | null
          macos_sha256?: string | null
          macos_url?: string | null
          release_notes_url?: string | null
          version: string
          windows_filename?: string | null
          windows_sha256?: string | null
          windows_url?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          is_latest?: boolean
          linux_filename?: string | null
          linux_sha256?: string | null
          linux_url?: string | null
          macos_filename?: string | null
          macos_sha256?: string | null
          macos_url?: string | null
          release_notes_url?: string | null
          version?: string
          windows_filename?: string | null
          windows_sha256?: string | null
          windows_url?: string | null
        }
        Relationships: []
      }
      gateway_tokens: {
        Row: {
          created_at: string
          gateway_id: string
          id: string
          revoked_at: string | null
          token_hash: string
        }
        Insert: {
          created_at?: string
          gateway_id: string
          id?: string
          revoked_at?: string | null
          token_hash: string
        }
        Update: {
          created_at?: string
          gateway_id?: string
          id?: string
          revoked_at?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "gateway_tokens_gateway_id_fkey"
            columns: ["gateway_id"]
            isOneToOne: false
            referencedRelation: "gateways"
            referencedColumns: ["id"]
          },
        ]
      }
      gateways: {
        Row: {
          branch_id: string | null
          capabilities: Json
          cf_tunnel_id: string | null
          created_at: string
          id: string
          last_seen_at: string | null
          name: string
          os: string | null
          public_status: string
          relay_connected_at: string | null
          status: string
          tenant_id: string
          tunnel_hostname: string | null
          tunnel_status: string | null
          updated_at: string
          version: string | null
        }
        Insert: {
          branch_id?: string | null
          capabilities?: Json
          cf_tunnel_id?: string | null
          created_at?: string
          id?: string
          last_seen_at?: string | null
          name?: string
          os?: string | null
          public_status?: string
          relay_connected_at?: string | null
          status?: string
          tenant_id: string
          tunnel_hostname?: string | null
          tunnel_status?: string | null
          updated_at?: string
          version?: string | null
        }
        Update: {
          branch_id?: string | null
          capabilities?: Json
          cf_tunnel_id?: string | null
          created_at?: string
          id?: string
          last_seen_at?: string | null
          name?: string
          os?: string | null
          public_status?: string
          relay_connected_at?: string | null
          status?: string
          tenant_id?: string
          tunnel_hostname?: string | null
          tunnel_status?: string | null
          updated_at?: string
          version?: string | null
        }
        Relationships: []
      }
      menu_visibility: {
        Row: {
          created_at: string
          created_by: string | null
          display_order: number
          id: string
          menu_item: string
          scope_id: string
          updated_at: string
          updated_by: string | null
          visibility_scope: string
          visible: boolean
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          display_order?: number
          id?: string
          menu_item: string
          scope_id?: string
          updated_at?: string
          updated_by?: string | null
          visibility_scope?: string
          visible?: boolean
        }
        Update: {
          created_at?: string
          created_by?: string | null
          display_order?: number
          id?: string
          menu_item?: string
          scope_id?: string
          updated_at?: string
          updated_by?: string | null
          visibility_scope?: string
          visible?: boolean
        }
        Relationships: []
      }
      model_assignments: {
        Row: {
          active: boolean
          assigned_at: string
          assigned_by: string | null
          assignment_source: string | null
          id: string
          llm_recommendation_id: string | null
          model_id: string
          notes: string | null
          override_flag: boolean | null
          override_reason: string | null
          scope_id: string
          scope_type: string
          task_type: string
        }
        Insert: {
          active?: boolean
          assigned_at?: string
          assigned_by?: string | null
          assignment_source?: string | null
          id?: string
          llm_recommendation_id?: string | null
          model_id: string
          notes?: string | null
          override_flag?: boolean | null
          override_reason?: string | null
          scope_id?: string
          scope_type?: string
          task_type?: string
        }
        Update: {
          active?: boolean
          assigned_at?: string
          assigned_by?: string | null
          assignment_source?: string | null
          id?: string
          llm_recommendation_id?: string | null
          model_id?: string
          notes?: string | null
          override_flag?: boolean | null
          override_reason?: string | null
          scope_id?: string
          scope_type?: string
          task_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "model_assignments_llm_recommendation_id_fkey"
            columns: ["llm_recommendation_id"]
            isOneToOne: false
            referencedRelation: "tenant_model_recommendation"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "model_assignments_model_id_fkey"
            columns: ["model_id"]
            isOneToOne: false
            referencedRelation: "model_registry"
            referencedColumns: ["id"]
          },
        ]
      }
      model_registry: {
        Row: {
          architecture: string
          artifact_filename: string | null
          artifact_path: string
          artifact_url: string | null
          category: string
          config_json: Json
          created_at: string
          created_by: string | null
          description: string
          embedding_dim: number
          id: string
          metadata: Json | null
          metrics: Json | null
          model_name: string
          model_work_type: string | null
          provider_type: string | null
          source_mode: string
          specialization_json: Json | null
          status: string
          task_type: string
          tenant_id: string | null
          training_dataset: string
          updated_at: string
          updated_by: string | null
          validation_status: string
          version: string
        }
        Insert: {
          architecture?: string
          artifact_filename?: string | null
          artifact_path?: string
          artifact_url?: string | null
          category?: string
          config_json?: Json
          created_at?: string
          created_by?: string | null
          description?: string
          embedding_dim?: number
          id?: string
          metadata?: Json | null
          metrics?: Json | null
          model_name: string
          model_work_type?: string | null
          provider_type?: string | null
          source_mode?: string
          specialization_json?: Json | null
          status?: string
          task_type?: string
          tenant_id?: string | null
          training_dataset?: string
          updated_at?: string
          updated_by?: string | null
          validation_status?: string
          version?: string
        }
        Update: {
          architecture?: string
          artifact_filename?: string | null
          artifact_path?: string
          artifact_url?: string | null
          category?: string
          config_json?: Json
          created_at?: string
          created_by?: string | null
          description?: string
          embedding_dim?: number
          id?: string
          metadata?: Json | null
          metrics?: Json | null
          model_name?: string
          model_work_type?: string | null
          provider_type?: string | null
          source_mode?: string
          specialization_json?: Json | null
          status?: string
          task_type?: string
          tenant_id?: string | null
          training_dataset?: string
          updated_at?: string
          updated_by?: string | null
          validation_status?: string
          version?: string
        }
        Relationships: []
      }
      model_secrets: {
        Row: {
          created_at: string
          encrypted_value: string
          id: string
          model_id: string
          secret_name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          encrypted_value?: string
          id?: string
          model_id: string
          secret_name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          encrypted_value?: string
          id?: string
          model_id?: string
          secret_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "model_secrets_model_id_fkey"
            columns: ["model_id"]
            isOneToOne: false
            referencedRelation: "model_registry"
            referencedColumns: ["id"]
          },
        ]
      }
      pairing_codes: {
        Row: {
          claimed_at: string | null
          code: string
          created_at: string
          expires_at: string
          id: string
          tenant_id: string
        }
        Insert: {
          claimed_at?: string | null
          code: string
          created_at?: string
          expires_at: string
          id?: string
          tenant_id: string
        }
        Update: {
          claimed_at?: string | null
          code?: string
          created_at?: string
          expires_at?: string
          id?: string
          tenant_id?: string
        }
        Relationships: []
      }
      payment_transactions: {
        Row: {
          amount: number
          created_at: string
          currency: string
          failure_reason: string | null
          id: string
          payment_type: string
          provider: string
          provider_invoice_id: string | null
          provider_transaction_id: string | null
          status: string
          subscription_id: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          amount?: number
          created_at?: string
          currency?: string
          failure_reason?: string | null
          id?: string
          payment_type?: string
          provider: string
          provider_invoice_id?: string | null
          provider_transaction_id?: string | null
          status?: string
          subscription_id?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          currency?: string
          failure_reason?: string | null
          id?: string
          payment_type?: string
          provider?: string
          provider_invoice_id?: string | null
          provider_transaction_id?: string | null
          status?: string
          subscription_id?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_transactions_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "tenant_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      persons: {
        Row: {
          created_at: string
          display_name: string
          email: string | null
          external_id: string | null
          id: string
          notes: string | null
          phone: string | null
          status: string
          surname: string
          tags: Database["public"]["Enums"]["person_tag"][] | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name: string
          email?: string | null
          external_id?: string | null
          id?: string
          notes?: string | null
          phone?: string | null
          status?: string
          surname?: string
          tags?: Database["public"]["Enums"]["person_tag"][] | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string
          email?: string | null
          external_id?: string | null
          id?: string
          notes?: string | null
          phone?: string | null
          status?: string
          surname?: string
          tags?: Database["public"]["Enums"]["person_tag"][] | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string
          full_name: string
          id: string
          is_platform_admin: boolean
          last_login_at: string | null
          preferred_language: string
          status: string
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email?: string
          full_name?: string
          id: string
          is_platform_admin?: boolean
          last_login_at?: string | null
          preferred_language?: string
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          is_platform_admin?: boolean
          last_login_at?: string | null
          preferred_language?: string
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      relay_audit_logs: {
        Row: {
          action: string
          camera_id: string | null
          created_at: string
          gateway_id: string | null
          id: string
          ip: unknown
          metadata: Json
          outcome: string
          tenant_id: string | null
          user_agent: string | null
          user_id: string | null
        }
        Insert: {
          action: string
          camera_id?: string | null
          created_at?: string
          gateway_id?: string | null
          id?: string
          ip?: unknown
          metadata?: Json
          outcome?: string
          tenant_id?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string
          camera_id?: string | null
          created_at?: string
          gateway_id?: string | null
          id?: string
          ip?: unknown
          metadata?: Json
          outcome?: string
          tenant_id?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      relay_bandwidth_usage: {
        Row: {
          bytes_egress: number
          day: string
          frames_egress: number
          id: string
          tenant_id: string
          updated_at: string
          viewer_seconds: number
        }
        Insert: {
          bytes_egress?: number
          day?: string
          frames_egress?: number
          id?: string
          tenant_id: string
          updated_at?: string
          viewer_seconds?: number
        }
        Update: {
          bytes_egress?: number
          day?: string
          frames_egress?: number
          id?: string
          tenant_id?: string
          updated_at?: string
          viewer_seconds?: number
        }
        Relationships: []
      }
      relay_viewer_sessions: {
        Row: {
          bytes_sent: number
          camera_id: string
          client_ip: string | null
          ended_at: string | null
          frames_sent: number
          id: string
          mode: string
          started_at: string
          stream_session_id: string | null
          tenant_id: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          bytes_sent?: number
          camera_id: string
          client_ip?: string | null
          ended_at?: string | null
          frames_sent?: number
          id?: string
          mode?: string
          started_at?: string
          stream_session_id?: string | null
          tenant_id: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          bytes_sent?: number
          camera_id?: string
          client_ip?: string | null
          ended_at?: string | null
          frames_sent?: number
          id?: string
          mode?: string
          started_at?: string
          stream_session_id?: string | null
          tenant_id?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: []
      }
      service_event_subscriptions: {
        Row: {
          created_at: string
          enabled: boolean
          event_code: string
          id: string
          service_config_id: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          event_code: string
          id?: string
          service_config_id: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          event_code?: string
          id?: string
          service_config_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_event_subscriptions_service_config_id_fkey"
            columns: ["service_config_id"]
            isOneToOne: false
            referencedRelation: "external_service_configs"
            referencedColumns: ["id"]
          },
        ]
      }
      stream_errors: {
        Row: {
          camera_id: string
          code: string | null
          context: Json
          created_at: string
          gateway_id: string | null
          id: string
          message: string
          severity: string
          source: string
          stream_session_id: string | null
          tenant_id: string
        }
        Insert: {
          camera_id: string
          code?: string | null
          context?: Json
          created_at?: string
          gateway_id?: string | null
          id?: string
          message: string
          severity?: string
          source?: string
          stream_session_id?: string | null
          tenant_id: string
        }
        Update: {
          camera_id?: string
          code?: string | null
          context?: Json
          created_at?: string
          gateway_id?: string | null
          id?: string
          message?: string
          severity?: string
          source?: string
          stream_session_id?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      stream_health_logs: {
        Row: {
          bitrate_kbps: number | null
          camera_id: string
          created_at: string
          decoded_fps: number | null
          delivered_fps: number | null
          gateway_id: string
          id: number
          latency_ms: number | null
          source_fps: number | null
          stream_session_id: string | null
          tenant_id: string
          viewer_count: number
        }
        Insert: {
          bitrate_kbps?: number | null
          camera_id: string
          created_at?: string
          decoded_fps?: number | null
          delivered_fps?: number | null
          gateway_id: string
          id?: number
          latency_ms?: number | null
          source_fps?: number | null
          stream_session_id?: string | null
          tenant_id: string
          viewer_count?: number
        }
        Update: {
          bitrate_kbps?: number | null
          camera_id?: string
          created_at?: string
          decoded_fps?: number | null
          delivered_fps?: number | null
          gateway_id?: string
          id?: number
          latency_ms?: number | null
          source_fps?: number | null
          stream_session_id?: string | null
          tenant_id?: string
          viewer_count?: number
        }
        Relationships: []
      }
      tenant_licenses: {
        Row: {
          created_at: string
          id: string
          license_key: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          license_key: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          license_key?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_licenses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_model_analytics_snapshot: {
        Row: {
          created_at: string
          id: string
          metrics_json: Json
          snapshot_period_end: string | null
          snapshot_period_start: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          metrics_json?: Json
          snapshot_period_end?: string | null
          snapshot_period_start?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          metrics_json?: Json
          snapshot_period_end?: string | null
          snapshot_period_start?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      tenant_model_profile: {
        Row: {
          assignment_mode: string
          camera_profile_json: Json
          created_at: string
          created_by: string | null
          environment_type: string
          id: string
          notes: string | null
          tenant_id: string
          updated_at: string
          updated_by: string | null
          use_case: string
        }
        Insert: {
          assignment_mode?: string
          camera_profile_json?: Json
          created_at?: string
          created_by?: string | null
          environment_type?: string
          id?: string
          notes?: string | null
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
          use_case?: string
        }
        Update: {
          assignment_mode?: string
          camera_profile_json?: Json
          created_at?: string
          created_by?: string | null
          environment_type?: string
          id?: string
          notes?: string | null
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
          use_case?: string
        }
        Relationships: []
      }
      tenant_model_recommendation: {
        Row: {
          analytics_snapshot_id: string | null
          auto_assign_eligible: boolean
          confidence_score: number | null
          created_at: string
          created_by: string | null
          id: string
          llm_model_registry_id: string | null
          recommendation_json: Json
          status: string
          summary: string | null
          tenant_id: string
        }
        Insert: {
          analytics_snapshot_id?: string | null
          auto_assign_eligible?: boolean
          confidence_score?: number | null
          created_at?: string
          created_by?: string | null
          id?: string
          llm_model_registry_id?: string | null
          recommendation_json?: Json
          status?: string
          summary?: string | null
          tenant_id: string
        }
        Update: {
          analytics_snapshot_id?: string | null
          auto_assign_eligible?: boolean
          confidence_score?: number | null
          created_at?: string
          created_by?: string | null
          id?: string
          llm_model_registry_id?: string | null
          recommendation_json?: Json
          status?: string
          summary?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_model_recommendation_analytics_snapshot_id_fkey"
            columns: ["analytics_snapshot_id"]
            isOneToOne: false
            referencedRelation: "tenant_model_analytics_snapshot"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_model_recommendation_llm_model_registry_id_fkey"
            columns: ["llm_model_registry_id"]
            isOneToOne: false
            referencedRelation: "model_registry"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_subscriptions: {
        Row: {
          billing_plan_id: string
          cancel_at_period_end: boolean
          cancelled_at: string | null
          created_at: string
          created_by: string | null
          current_period_end: string | null
          current_period_start: string | null
          custom_terms_json: Json | null
          id: string
          payment_provider: string | null
          provider_customer_id: string | null
          provider_price_id: string | null
          provider_subscription_id: string | null
          status: string
          tenant_id: string
          trial_end_at: string | null
          trial_start_at: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          billing_plan_id: string
          cancel_at_period_end?: boolean
          cancelled_at?: string | null
          created_at?: string
          created_by?: string | null
          current_period_end?: string | null
          current_period_start?: string | null
          custom_terms_json?: Json | null
          id?: string
          payment_provider?: string | null
          provider_customer_id?: string | null
          provider_price_id?: string | null
          provider_subscription_id?: string | null
          status?: string
          tenant_id: string
          trial_end_at?: string | null
          trial_start_at?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          billing_plan_id?: string
          cancel_at_period_end?: boolean
          cancelled_at?: string | null
          created_at?: string
          created_by?: string | null
          current_period_end?: string | null
          current_period_start?: string | null
          custom_terms_json?: Json | null
          id?: string
          payment_provider?: string | null
          provider_customer_id?: string | null
          provider_price_id?: string | null
          provider_subscription_id?: string | null
          status?: string
          tenant_id?: string
          trial_end_at?: string | null
          trial_start_at?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_subscriptions_billing_plan_id_fkey"
            columns: ["billing_plan_id"]
            isOneToOne: false
            referencedRelation: "billing_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          company_name: string
          created_at: string
          created_by: string | null
          id: string
          industry: string
          is_trial: boolean
          normalized_company_name: string
          plan: string
          region: string
          status: string
          trial_expires_at: string | null
          trial_started_at: string | null
          updated_at: string
        }
        Insert: {
          company_name: string
          created_at?: string
          created_by?: string | null
          id?: string
          industry?: string
          is_trial?: boolean
          normalized_company_name: string
          plan?: string
          region?: string
          status?: string
          trial_expires_at?: string | null
          trial_started_at?: string | null
          updated_at?: string
        }
        Update: {
          company_name?: string
          created_at?: string
          created_by?: string | null
          id?: string
          industry?: string
          is_trial?: boolean
          normalized_company_name?: string
          plan?: string
          region?: string
          status?: string
          trial_expires_at?: string | null
          trial_started_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      tool_configurations: {
        Row: {
          config_json: Json | null
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          tenant_id: string | null
          tool_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          config_json?: Json | null
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          tenant_id?: string | null
          tool_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          config_json?: Json | null
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          tenant_id?: string | null
          tool_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tool_configurations_tool_id_fkey"
            columns: ["tool_id"]
            isOneToOne: false
            referencedRelation: "tool_registry"
            referencedColumns: ["id"]
          },
        ]
      }
      tool_registry: {
        Row: {
          active: boolean
          built_in: boolean
          category: string
          code: string
          created_at: string
          description: string | null
          icon_name: string | null
          id: string
          name: string
          requires_service: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          built_in?: boolean
          category?: string
          code: string
          created_at?: string
          description?: string | null
          icon_name?: string | null
          id?: string
          name: string
          requires_service?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          built_in?: boolean
          category?: string
          code?: string
          created_at?: string
          description?: string | null
          icon_name?: string | null
          id?: string
          name?: string
          requires_service?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      verification_logs: {
        Row: {
          camera_id: string | null
          confidence: number
          created_at: string
          embedding: number[] | null
          id: string
          matched: boolean
          metadata: Json | null
          mode: string
          person_id: string | null
          tenant_id: string
          thumbnail_url: string | null
        }
        Insert: {
          camera_id?: string | null
          confidence?: number
          created_at?: string
          embedding?: number[] | null
          id?: string
          matched?: boolean
          metadata?: Json | null
          mode?: string
          person_id?: string | null
          tenant_id: string
          thumbnail_url?: string | null
        }
        Update: {
          camera_id?: string | null
          confidence?: number
          created_at?: string
          embedding?: number[] | null
          id?: string
          matched?: boolean
          metadata?: Json | null
          mode?: string
          person_id?: string | null
          tenant_id?: string
          thumbnail_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "verification_logs_camera_id_fkey"
            columns: ["camera_id"]
            isOneToOne: false
            referencedRelation: "cameras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "verification_logs_person_id_fkey"
            columns: ["person_id"]
            isOneToOne: false
            referencedRelation: "persons"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_provider_configs: {
        Row: {
          active: boolean
          config_json: Json
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          provider_code: string
          tenant_id: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          active?: boolean
          config_json?: Json
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          provider_code?: string
          tenant_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active?: boolean
          config_json?: Json
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          provider_code?: string
          tenant_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      watchlist_alert_channels: {
        Row: {
          config: Json
          created_at: string
          enabled: boolean
          id: string
          type: string
          updated_at: string
          watchlist_item_id: string
        }
        Insert: {
          config?: Json
          created_at?: string
          enabled?: boolean
          id?: string
          type: string
          updated_at?: string
          watchlist_item_id: string
        }
        Update: {
          config?: Json
          created_at?: string
          enabled?: boolean
          id?: string
          type?: string
          updated_at?: string
          watchlist_item_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "watchlist_alert_channels_watchlist_item_id_fkey"
            columns: ["watchlist_item_id"]
            isOneToOne: false
            referencedRelation: "watchlist_items"
            referencedColumns: ["id"]
          },
        ]
      }
      watchlist_alert_logs: {
        Row: {
          channel_type: string
          created_at: string
          error_message: string | null
          id: string
          request_payload: Json
          response_payload: Json
          status: string
          watchlist_item_id: string
        }
        Insert: {
          channel_type: string
          created_at?: string
          error_message?: string | null
          id?: string
          request_payload?: Json
          response_payload?: Json
          status: string
          watchlist_item_id: string
        }
        Update: {
          channel_type?: string
          created_at?: string
          error_message?: string | null
          id?: string
          request_payload?: Json
          response_payload?: Json
          status?: string
          watchlist_item_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "watchlist_alert_logs_watchlist_item_id_fkey"
            columns: ["watchlist_item_id"]
            isOneToOne: false
            referencedRelation: "watchlist_items"
            referencedColumns: ["id"]
          },
        ]
      }
      watchlist_items: {
        Row: {
          cooldown_seconds: number
          created_at: string
          created_by: string | null
          enrollment_id: string | null
          id: string
          last_alert_sent_at: string | null
          notes: string | null
          person_id: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          cooldown_seconds?: number
          created_at?: string
          created_by?: string | null
          enrollment_id?: string | null
          id?: string
          last_alert_sent_at?: string | null
          notes?: string | null
          person_id: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          cooldown_seconds?: number
          created_at?: string
          created_by?: string | null
          enrollment_id?: string | null
          id?: string
          last_alert_sent_at?: string | null
          notes?: string | null
          person_id?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      webhook_configs: {
        Row: {
          created_at: string
          created_by: string | null
          event_subscriptions: string[] | null
          headers_json: Json | null
          id: string
          method: string
          retry_policy: Json | null
          secret_token: string | null
          status: string
          tenant_id: string | null
          title: string
          updated_at: string
          updated_by: string | null
          url: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          event_subscriptions?: string[] | null
          headers_json?: Json | null
          id?: string
          method?: string
          retry_policy?: Json | null
          secret_token?: string | null
          status?: string
          tenant_id?: string | null
          title: string
          updated_at?: string
          updated_by?: string | null
          url: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          event_subscriptions?: string[] | null
          headers_json?: Json | null
          id?: string
          method?: string
          retry_policy?: Json | null
          secret_token?: string | null
          status?: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
          updated_by?: string | null
          url?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      check_tenant_name_available: {
        Args: { p_company_name: string }
        Returns: boolean
      }
      cosine_similarity: { Args: { a: number[]; b: number[] }; Returns: number }
      get_tenant_user_ids: { Args: { _tenant_id: string }; Returns: string[] }
      get_user_role: {
        Args: { _user_id: string }
        Returns: Database["public"]["Enums"]["app_role"]
      }
      get_user_tenant_id: { Args: { _user_id: string }; Returns: string }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      identify_face: {
        Args: {
          p_embedding: number[]
          p_limit?: number
          p_occ_delta?: number
          p_occluded?: boolean
          p_tenant_id: string
          p_threshold?: number
          p_threshold_occ?: number
        }
        Returns: {
          confidence: number
          cosine: number
          display_name: string
          learned: boolean
          person_id: string
          reference: string
          tags: string[]
          template_id: string
        }[]
      }
      is_platform_admin: { Args: { _user_id: string }; Returns: boolean }
      match_hours: {
        Args: { p_hours?: number; p_since: string; p_tenant_id: string }
        Returns: { bucket: number; matches: number }[]
      }
      verify_face: {
        Args: {
          p_embedding: number[]
          p_person_id: string
          p_tenant_id: string
          p_threshold?: number
        }
        Returns: {
          confidence: number
          display_name: string
          matched: boolean
        }[]
      }
    }
    Enums: {
      app_role: "admin" | "operator" | "viewer"
      camera_status: "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN"
      camera_type: "ONVIF" | "RTSP" | "WEBCAM"
      enrollment_source: "UPLOAD" | "CAMERA_CAPTURE"
      person_tag: "Employee" | "VIP" | "Visitor" | "Blacklist"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "operator", "viewer"],
      camera_status: ["ONLINE", "OFFLINE", "ERROR", "UNKNOWN"],
      camera_type: ["ONVIF", "RTSP", "WEBCAM"],
      enrollment_source: ["UPLOAD", "CAMERA_CAPTURE"],
      person_tag: ["Employee", "VIP", "Visitor", "Blacklist"],
    },
  },
} as const
