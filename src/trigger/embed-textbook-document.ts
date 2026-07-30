// src/trigger/embed-textbook-document.ts
import { schemaTask } from "@trigger.dev/sdk";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { lineBasedChunks, batchChunksByTokenLimit, embedBatch, type EmbeddedChunk } from "../lib/chunking.js";

const payloadSchema = z.object({
  textbook_document_id: z.number(),
  file_link: z.string(),
});

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

export const embedTextbookDocument = schemaTask({
  id: "embed-textbook-document",
  schema: payloadSchema,
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 2_000,
    maxTimeoutInMs: 30_000,
    randomize: true,
  },
  // No maxDuration override -- pagination across many Voyage calls should
  // run to completion in one go rather than needing to survive a
  // serverless-style wall-clock ceiling, which is the whole reason this
  // moved off edge functions.
  run: async (payload) => {
    const { textbook_document_id, file_link } = payload;

    const { data: fileBlob, error: dlErr } = await supabase.storage
      .from("textbooks") // adjust to your actual bucket name
      .download(file_link);
    if (dlErr || !fileBlob) {
      throw new Error(`Could not download file at ${file_link}: ${dlErr?.message}`);
    }

    const text = await fileBlob.text();
    const chunks = lineBasedChunks(text);
    const batches = batchChunksByTokenLimit(chunks);

    const allResults: EmbeddedChunk[] = [];
    for (const [i, batch] of batches.entries()) {
      console.log(`Embedding batch ${i + 1}/${batches.length} (${batch.length} chunks) for textbook_document_id=${textbook_document_id}`);
      const result = await embedBatch(batch, process.env.VOYAGE_API_KEY!);
      allResults.push(...result);
    }

    const { error: rpcErr } = await supabase.rpc("process_textbook_embeddings", {
      p_textbook_document_id: textbook_document_id,
      p_chunks: allResults,
    });
    if (rpcErr) {
      throw new Error(`process_textbook_embeddings RPC failed: ${rpcErr.message}`);
    }

    return { textbook_document_id, chunk_count: allResults.length, batch_count: batches.length };
  },
  onFailure: async ({ payload, error }) => {
    // Only fires once retry.maxAttempts is fully exhausted -- this is the
    // terminal case, not a per-attempt hook. No cron sweep needed anymore;
    // trigger.dev owns the retry loop.
    await supabase.rpc("record_textbook_embedding_failure", {
      p_textbook_document_id: payload.textbook_document_id,
      p_error: String((error as Error)?.message ?? error).slice(0, 2000),
    });
  },
});
