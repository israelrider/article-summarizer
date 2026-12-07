import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";

export type Summary = {
  id: number;
  url: string;
  title: string | null;
  summary: string;
  model: string | null;
  created_at: string;
};

let client: SupabaseClient | undefined;

/** Server-only Supabase client using the service-role key (bypasses RLS). */
export function supabaseAdmin(): SupabaseClient {
  client ??= createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

export async function listSummaries(): Promise<Summary[]> {
  const { data, error } = await supabaseAdmin()
    .from("summaries")
    .select("id, url, title, summary, model, created_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Failed to load summaries: ${error.message}`);
  return data ?? [];
}
