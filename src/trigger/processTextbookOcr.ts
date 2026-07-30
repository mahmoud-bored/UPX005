import { schemaTask, AbortTaskRunError, logger } from "@trigger.dev/sdk";
import { z } from "zod";
import {
    supabase,
    STORAGE_BUCKET,
    METADATA_OUTPUT_PREFIX,
    SIGNED_URL_EXPIRES_IN_SECONDS,
} from "../lib/supabaseClient";
import { runMistralOcr } from "../lib/mistralOcr";
import { processOcrBlocks } from "../lib/ocrBlocks";

const payloadSchema = z.object({
    // z.coerce.number() so this still works whether the (not-yet-built)
    // Supabase -> Trigger.dev invocation ends up sending this as a JS
    // number or as a numeric string.
    textbook_document_id: z.coerce.number(),
});

type Payload = z.infer<typeof payloadSchema>;

function fileBaseName(filePath: string): string {
    const base = filePath.split("/").pop() ?? filePath;
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(0, dot) : base;
}

/** Updates textbook_document's progress/status columns. Logs but does not
 * throw on failure - this is progress bookkeeping, not the core of the task. */
async function markStatus(
    textbookDocumentId: number,
    status: "processing" | "failed",
    errorMessage?: string
) {
    const { error } = await supabase
        .from("textbook_document")
        .update({
            ocr_status: status,
            ocr_last_attempt_at: new Date().toISOString(),
            ...(errorMessage !== undefined ? { ocr_last_error: errorMessage.slice(0, 2000) } : {}),
        })
        .eq("textbook_document_id", textbookDocumentId);

    if (error) {
        logger.error("Failed to update ocr_status", { textbookDocumentId, status, error });
    }
}

export const processTextbookOcr = schemaTask({
    id: "process-textbook-ocr",
    schema: payloadSchema,
    run: async ({ textbook_document_id }) => {
        logger.info("Starting textbook OCR", { textbook_document_id });

        // 1. Load the textbook_document row
        const { data: textbookDoc, error: textbookDocError } = await supabase
            .from("textbook_document")
            .select("textbook_document_id, file_id")
            .eq("textbook_document_id", textbook_document_id)
            .maybeSingle();

        if (textbookDocError) {
            throw new Error(`Failed to load textbook_document: ${textbookDocError.message}`);
        }
        if (!textbookDoc) {
            // Wrong/missing id - retrying won't make the row appear.
            throw new AbortTaskRunError(
                `No textbook_document row found for id ${textbook_document_id}`
            );
        }

        await markStatus(textbook_document_id, "processing");

        // 2. Load the source file row (to get its storage path)
        const { data: sourceFile, error: sourceFileError } = await supabase
            .from("file")
            .select("file_id, file_path, academy_id, type, bucket_name")
            .eq("file_id", textbookDoc.file_id)
            .maybeSingle();

        if (sourceFileError) {
            throw new Error(
                `Failed to load file row ${textbookDoc.file_id}: ${sourceFileError.message}`
            );
        }
        if (!sourceFile || !sourceFile.file_path || !sourceFile.bucket_name) {
            throw new AbortTaskRunError(
                `file row ${textbookDoc.file_id} is missing or has no file_path/bucket_name`
            );
        }

        // 3. Sign a URL for the source PDF and hand that straight to Mistral
        const { data: signed, error: signError } = await supabase.storage
            .from(sourceFile.bucket_name)
            .createSignedUrl(sourceFile.file_path, SIGNED_URL_EXPIRES_IN_SECONDS);

        if (signError || !signed?.signedUrl) {
            throw new Error(
                `Failed to sign URL for ${sourceFile.file_path}: ${signError?.message ?? "no URL returned"}`
            );
        }

        // 4. OCR it
        logger.info("Calling Mistral OCR 4", { file_path: sourceFile.file_path });
        const ocrResponse = await runMistralOcr(signed.signedUrl);

        // 5. Add block ids + build the .md, in one pass so numbering can never drift
        const { augmented, markdown } = processOcrBlocks(ocrResponse);
        const pageCount = ocrResponse.pages.length;

        // 6. Upload both files
        const baseName = fileBaseName(sourceFile.file_path);
        const jsonPath = `${METADATA_OUTPUT_PREFIX}${baseName}_metadata.json`;
        const mdPath = `${METADATA_OUTPUT_PREFIX}${baseName}_metadata.md`;

        const { error: jsonUploadError } = await supabase.storage
            .from(sourceFile.bucket_name)
            .upload(jsonPath, Buffer.from(JSON.stringify(augmented, null, 2), "utf-8"), {
                contentType: "application/json",
                upsert: true,
            });
        if (jsonUploadError) {
            throw new Error(`Failed to upload metadata JSON: ${jsonUploadError.message}`);
        }

        const { error: mdUploadError } = await supabase.storage
            .from(STORAGE_BUCKET)
            .upload(mdPath, Buffer.from(markdown, "utf-8"), {
                contentType: "text/markdown",
                upsert: true,
            });
        if (mdUploadError) {
            throw new Error(`Failed to upload metadata markdown: ${mdUploadError.message}`);
        }

        // 7. Register both new files in `file`, carrying over academy_id/type
        // from the source file.
        const { data: jsonFileRow, error: jsonFileErr } = await supabase
            .from("file")
            .insert({
                file_path: jsonPath,
                academy_id: sourceFile.academy_id,
                type: sourceFile.type ?? "private",
            })
            .select("file_id")
            .single();
        if (jsonFileErr || !jsonFileRow) {
            throw new Error(`Failed to insert file row for JSON: ${jsonFileErr?.message}`);
        }

        const { data: mdFileRow, error: mdFileErr } = await supabase
            .from("file")
            .insert({
                file_path: mdPath,
                academy_id: sourceFile.academy_id,
                type: sourceFile.type ?? "private",
            })
            .select("file_id")
            .single();
        if (mdFileErr || !mdFileRow) {
            throw new Error(`Failed to insert file row for markdown: ${mdFileErr?.message}`);
        }

        // 8. Point textbook_document at both new files and mark it done
        const { error: finalError } = await supabase
            .from("textbook_document")
            .update({
                textbook_metadata_file_id: jsonFileRow.file_id,
                ocr_text_file_id: mdFileRow.file_id,
                ocr_status: "completed",
                ocr_last_error: null,
                number_of_pages: pageCount,
            })
            .eq("textbook_document_id", textbook_document_id);

        if (finalError) {
            throw new Error(`Failed to finalize textbook_document: ${finalError.message}`);
        }

        logger.info("Textbook OCR completed", {
            textbook_document_id,
            json_file_id: jsonFileRow.file_id,
            md_file_id: mdFileRow.file_id,
            pageCount,
        });

        return {
            textbook_document_id,
            json_file_id: jsonFileRow.file_id,
            md_file_id: mdFileRow.file_id,
            pageCount,
        };
    },

    // Runs exactly once - only after every retry has been exhausted (or
    // right away after an AbortTaskRunError) - so this is where the
    // terminal "failed" state gets written, instead of flipping ocr_status
    // to failed on every individual attempt.
    onFailure: async ({ payload, error }: { payload: Payload; error: unknown }) => {
        logger.error("Textbook OCR permanently failed", {
            textbook_document_id: payload.textbook_document_id,
            error,
        });
        await markStatus(
            payload.textbook_document_id,
            "failed",
            error instanceof Error ? error.message : String(error)
        );
    },
});
