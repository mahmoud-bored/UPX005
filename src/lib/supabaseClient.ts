import { createClient } from "@supabase/supabase-js";
import { Database } from "./database.types";
/**
 * Shared Supabase client using the service-role key, so it bypasses RLS.
 * Safe here because this only ever runs server-side inside a Trigger.dev
 * task - it's never shipped to a browser.
 */
export const supabase = createClient<Database>(
  process.env.SUPABASE_URL ?? "",
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

/**
 * TODO confirm: the `file` table has no bucket column, which is why this
 * assumes one shared bucket for every file - source PDFs and generated
 * metadata alike - with `file_path` holding the path *within* that bucket.
 * Replace with the real bucket name. If source PDFs and generated
 * metadata actually live in two different buckets, split this into
 * SOURCE_BUCKET / OUTPUT_BUCKET and use each where appropriate below.
 */
export const STORAGE_BUCKET = "TODO_CONFIRM_BUCKET_NAME";

export const METADATA_OUTPUT_PREFIX = "med/textbooks/metadata_files/";

/** How long the signed URL handed to Mistral stays valid. */
export const SIGNED_URL_EXPIRES_IN_SECONDS = 30 * 60; // 30 Minutes
