// src/lib/chunking.ts
// This is the same logic already unit-tested against realistic data volumes
// (see the earlier Node test run: 250 chunks / 4 batches for a 3k-line doc,
// 1250 chunks / 19 batches for a 15k-line doc, no chunks lost or duplicated).

export interface LineChunk {
  text: string;
  start_line: number;
  end_line: number;
}

export interface EmbeddedChunk {
  chunk_text: string;
  chunk_embedding: number[];
  start_line: number;
  end_line: number;
}

export function lineBasedChunks(
  text: string,
  linesPerChunk = 15,
  overlap = 3,
): LineChunk[] {
  const lines = text.split("\n");
  const chunks: LineChunk[] = [];
  const step = linesPerChunk - overlap;
  for (let i = 0; i < lines.length; i += step) {
    const slice = lines.slice(i, i + linesPerChunk);
    if (slice.length === 0) break;
    chunks.push({ text: slice.join("\n"), start_line: i + 1, end_line: i + slice.length });
    if (i + linesPerChunk >= lines.length) break;
  }
  return chunks;
}

// Deliberately conservative estimate (chars/4). Re-validate against
// Voyage's actual usage.total_tokens if real-world 400s appear despite
// passing this check.
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function batchChunksByTokenLimit(
  chunks: LineChunk[],
  maxTokens = 28000,
): LineChunk[][] {
  const batches: LineChunk[][] = [];
  let current: LineChunk[] = [];
  let currentTokens = 0;
  for (const chunk of chunks) {
    const t = estimateTokens(chunk.text);
    if (current.length > 0 && currentTokens + t > maxTokens) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(chunk);
    currentTokens += t;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

interface VoyageContextualizedResponse {
  data: Array<{ index: number; data: Array<{ index: number; embedding: number[] }> }>;
  model: string;
  usage?: { total_tokens: number };
}

export async function embedBatch(batch: LineChunk[], voyageApiKey: string): Promise<EmbeddedChunk[]> {
  const res = await fetch("https://api.voyageai.com/v1/contextualizedembeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${voyageApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      inputs: [batch.map((c) => c.text)],
      input_type: "document",
      model: "voyage-context-4",
      output_dimension: 1024,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Voyage API ${res.status}: ${body.slice(0, 500)}`);
  }

  const json = (await res.json()) as VoyageContextualizedResponse;
  const embeddedChunks = json.data[0].data;

  if (embeddedChunks.length !== batch.length) {
    throw new Error(`Chunk count mismatch: sent ${batch.length}, got back ${embeddedChunks.length}`);
  }

  return embeddedChunks.map((e, i) => ({
    chunk_text: batch[i].text,
    chunk_embedding: e.embedding,
    start_line: batch[i].start_line,
    end_line: batch[i].end_line,
  }));
}
