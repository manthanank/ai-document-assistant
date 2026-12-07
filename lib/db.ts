import { Pool } from "pg";

const globalForPg = globalThis as unknown as {
  pgPool: Pool | undefined;
};

export const isDatabaseConfigured = (): boolean => {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
};

export const isOpenAiConfigured = (): boolean => {
  return Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim().length > 0);
};

export function getPool(): Pool | null {
  if (!isDatabaseConfigured()) return null;
  if (!globalForPg.pgPool) {
    globalForPg.pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
    });
  }
  return globalForPg.pgPool;
}

export async function createOpenAiEmbedding(text: string): Promise<number[] | null> {
  if (!isOpenAiConfigured()) return null;
  try {
    const res = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: "text-embedding-3-small",
        input: text.slice(0, 8000),
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const vector = data?.data?.[0]?.embedding;
    return Array.isArray(vector) ? vector : null;
  } catch {
    return null;
  }
}

export async function generateOpenAiRagAnswer(
  query: string,
  contexts: { title: string; pageNumber: number; chunkIndex: number; content: string }[]
): Promise<{ answer: string; tokensUsed: number } | null> {
  if (!isOpenAiConfigured() || contexts.length === 0) return null;
  try {
    const contextText = contexts
      .map(
        (c, i) =>
          `[Source ${i + 1}: ${c.title}, Page ${c.pageNumber}, Chunk ${c.chunkIndex}]\n${c.content}`
      )
      .join("\n\n");

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "You are DocuMind AI. Answer strictly based on the provided document excerpts and cite sources accurately.",
          },
          {
            role: "user",
            content: `Context:\n${contextText}\n\nQuestion: ${query}`,
          },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const answer = data?.choices?.[0]?.message?.content;
    if (!answer) return null;
    const tokensUsed = Number(data?.usage?.total_tokens) || 350;
    return { answer, tokensUsed };
  } catch {
    return null;
  }
}
