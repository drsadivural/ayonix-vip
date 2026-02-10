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
      cameras: {
        Row: {
          created_at: string
          fps: number | null
          id: string
          ip: string | null
          last_seen_at: string | null
          name: string
          onvif_password: string | null
          onvif_username: string | null
          port: number | null
          resolution: string | null
          rtsp_url: string | null
          status: Database["public"]["Enums"]["camera_status"]
          tenant_id: string
          type: Database["public"]["Enums"]["camera_type"]
          updated_at: string
          xaddr: string | null
        }
        Insert: {
          created_at?: string
          fps?: number | null
          id?: string
          ip?: string | null
          last_seen_at?: string | null
          name: string
          onvif_password?: string | null
          onvif_username?: string | null
          port?: number | null
          resolution?: string | null
          rtsp_url?: string | null
          status?: Database["public"]["Enums"]["camera_status"]
          tenant_id: string
          type?: Database["public"]["Enums"]["camera_type"]
          updated_at?: string
          xaddr?: string | null
        }
        Update: {
          created_at?: string
          fps?: number | null
          id?: string
          ip?: string | null
          last_seen_at?: string | null
          name?: string
          onvif_password?: string | null
          onvif_username?: string | null
          port?: number | null
          resolution?: string | null
          rtsp_url?: string | null
          status?: Database["public"]["Enums"]["camera_status"]
          tenant_id?: string
          type?: Database["public"]["Enums"]["camera_type"]
          updated_at?: string
          xaddr?: string | null
        }
        Relationships: []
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
      face_embeddings: {
        Row: {
          created_at: string
          embedding: number[] | null
          id: string
          model_version: string | null
          person_id: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          embedding?: number[] | null
          id?: string
          model_version?: string | null
          person_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          embedding?: number[] | null
          id?: string
          model_version?: string | null
          person_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "face_embeddings_person_id_fkey"
            columns: ["person_id"]
            isOneToOne: false
            referencedRelation: "persons"
            referencedColumns: ["id"]
          },
        ]
      }
      persons: {
        Row: {
          created_at: string
          display_name: string
          external_id: string | null
          id: string
          status: string
          tags: Database["public"]["Enums"]["person_tag"][] | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name: string
          external_id?: string | null
          id?: string
          status?: string
          tags?: Database["public"]["Enums"]["person_tag"][] | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string
          external_id?: string | null
          id?: string
          status?: string
          tags?: Database["public"]["Enums"]["person_tag"][] | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      camera_status: "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN"
      camera_type: "ONVIF" | "RTSP"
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
      camera_status: ["ONLINE", "OFFLINE", "ERROR", "UNKNOWN"],
      camera_type: ["ONVIF", "RTSP"],
      enrollment_source: ["UPLOAD", "CAMERA_CAPTURE"],
      person_tag: ["Employee", "VIP", "Visitor", "Blacklist"],
    },
  },
} as const
