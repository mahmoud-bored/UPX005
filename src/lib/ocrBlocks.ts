import type {
    OcrResponse,
    AugmentedOcrResponse,
    AugmentedOcrBlock,
    AugmentedOcrPage,
} from "./types";

const PAGE_LABEL_WIDTH = 3; // PG_004
const BLOCK_LABEL_WIDTH = 8; // BLOCK_00000008

function pad(value: number, width: number): string {
    return String(value).padStart(width, "0");
}

export interface BlockProcessingResult {
    augmented: AugmentedOcrResponse;
    markdown: string;
}

/**
 * Walks every block of every page, in flat reading order, and:
 *
 *  1. assigns each one an id: "PG_xxx::BLOCK_xxxxxxxx::TYPE"
 *  2. writes that id (wrapped as `====[id]====`) into the .md as a
 *     separator line, immediately followed by the block's own content
 *  3. adds that same id (unwrapped, so it matches exactly) as a new
 *     `block_id` key on the block's JSON object - every other key,
 *     including `content`, is passed through untouched
 *
 * The block counter is a single running counter for the whole document
 * (never reset per page). The page number is Mistral's own 0-indexed
 * `page.index`, shown 1-indexed (first page = PG_001).
 *
 * Every block is included, even ones with empty or placeholder content -
 * nothing is filtered out.
 */
export function processOcrBlocks(ocr: OcrResponse): BlockProcessingResult {
    let blockCounter = 0;
    const mdLines: string[] = [];

    const augmentedPages: AugmentedOcrPage[] = ocr.pages.map((page) => {
        const pageLabel = pad(page.index + 1, PAGE_LABEL_WIDTH);

        const augmentedBlocks: AugmentedOcrBlock[] = (page.blocks ?? []).map((block) => {
            blockCounter += 1;
            const blockLabel = pad(blockCounter, BLOCK_LABEL_WIDTH);
            const typeLabel = (block.type || "unknown").toUpperCase();
            const blockId = `PG_${pageLabel}::BLOCK_${blockLabel}::${typeLabel}`;

            mdLines.push(`====[${blockId}]====`);
            mdLines.push(block.content ?? "");
            mdLines.push("");

            return { ...block, block_id: blockId };
        });

        return { ...page, blocks: augmentedBlocks };
    });

    const augmented: AugmentedOcrResponse = { ...ocr, pages: augmentedPages };
    const markdown = mdLines.join("\n").trimEnd() + "\n";

    return { augmented, markdown };
}
