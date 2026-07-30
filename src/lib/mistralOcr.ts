import { AbortTaskRunError } from "@trigger.dev/sdk";
import type { OcrResponse } from "./types";

const MISTRAL_API_BASE_URL = "https://api.mistral.ai";
const MISTRAL_OCR_PATH = "/v1/ocr";
export const MISTRAL_OCR_MODEL = "mistral-ocr-4-0";
const REQUEST_TIMEOUT_MS = 8 * 60 * 1000; // 8 minutes - leaves headroom under maxDuration: 600

function toCamelCase(key: string): string {
    return key.replace(/_([a-zA-Z0-9])/g, (_match, char: string) => char.toUpperCase());
}

/**
 * Recursively converts every snake_case object key to camelCase. Array
 * items and primitive values (strings, numbers, booleans, null) pass
 * through untouched - only object KEYS are renamed, never string content.
 *
 * Used instead of hand-typing/validating against a fixed schema so we
 * never silently drop a field: OCR 4 is a five-week-old model and its
 * response shape is still moving.
 */
export function camelizeKeysDeep(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(camelizeKeysDeep);
    }
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([key, v]) => [
                toCamelCase(key),
                camelizeKeysDeep(v),
            ])
        );
    }
    return value;
}

/**
 * Calls Mistral OCR 4 directly over REST (POST /v1/ocr) instead of going
 * through @mistralai/mistralai. The official SDK validates responses
 * against a Zod schema before handing them back, which *silently strips
 * any key that schema doesn't declare* - by default Zod drops unknown
 * keys rather than erroring. For a model whose response shape is still
 * evolving, that risks the stored JSON quietly not being "raw" anymore.
 * A plain fetch + a generic snake_case -> camelCase pass keeps every
 * field Mistral actually sends, whatever it is.
 *
 * Options, matching what was asked for:
 * - include_blocks: true                  -> paragraph-level bounding boxes + block types
 * - confidence_scores_granularity: "page" -> page-level aggregate confidence only,
 *   not a per-word array (keeps the response - and our stored JSON - much smaller)
 * - table_format is deliberately omitted. Per Mistral's docs, leaving it unset
 *   is what keeps tables inline as markdown inside the surrounding block content.
 *   Explicitly passing table_format: "markdown" actually does the opposite - it
 *   pulls tables OUT into their own separate blocks. Worth double-checking
 *   against a real response, since this one is easy to get backwards.
 */
export async function runMistralOcr(documentUrl: string): Promise<OcrResponse> {
    const response = await fetch(`${MISTRAL_API_BASE_URL}${MISTRAL_OCR_PATH}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${process.env.MISTRAL_API_KEY ?? ""}`,
        },
        body: JSON.stringify({
            model: MISTRAL_OCR_MODEL,
            document: {
                type: "document_url",
                document_url: documentUrl,
            },
            include_blocks: true,
            confidence_scores_granularity: "page",
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
            // A 4xx (other than 429 rate-limiting) means the request itself was
            // rejected - bad/expired signed URL, unsupported file, malformed
            // request. Retrying 5 times won't fix that, so fail immediately
            // instead of burning the whole retry budget.
            throw new AbortTaskRunError(
                `Mistral OCR rejected the request (HTTP ${response.status}): ${bodyText.slice(0, 500)}`
            );
        }
        throw new Error(
            `Mistral OCR request failed (HTTP ${response.status}): ${bodyText.slice(0, 500)}`
        );
    }

    const raw = await response.json();
    return camelizeKeysDeep(raw) as OcrResponse;
}
