import { NextResponse } from "next/server";
import { generateRagResponse, searchSimilarChunks } from "@/lib/rag-engine";
import {
  createOpenAiEmbedding,
  generateOpenAiRagAnswer,
  getPool,
  isDatabaseConfigured,
  isOpenAiConfigured,
} from "@/lib/db";
import { Citation } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const { query, documents } = await request.json();

    if (!query) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }

    if (isOpenAiConfigured()) {
      let matchedContexts: {
        title: string;
        pageNumber: number;
        chunkIndex: number;
        content: string;
        similarity: number;
      }[] = [];

      if (isDatabaseConfigured()) {
        const pool = getPool();
        const queryEmbedding = pool ? await createOpenAiEmbedding(query) : null;
        if (pool && queryEmbedding) {
          try {
            const vecLiteral = `[${queryEmbedding.join(",")}]`;
            const res = await pool.query<{
              title: string;
              page_number: number;
              chunk_index: number;
              content: string;
              similarity: number;
            }>(
              `SELECT d.title, m.page_number, m.chunk_index, m.content, m.similarity
               FROM match_document_chunks($1::vector, 0.25, 3) m
               JOIN public.documents d ON d.id = m.document_id`,
              [vecLiteral]
            );
            matchedContexts = res.rows.map((r) => ({
              title: r.title,
              pageNumber: r.page_number,
              chunkIndex: r.chunk_index,
              content: r.content,
              similarity: Number(r.similarity),
            }));
          } catch (dbErr) {
            console.warn("[Chat API] Vector query fallback:", (dbErr as Error).message);
          }
        }
      }

      if (matchedContexts.length === 0 && Array.isArray(documents) && documents.length > 0) {
        matchedContexts = searchSimilarChunks(query, documents, 3).map(({ chunk, doc, similarity }) => ({
          title: doc.title,
          pageNumber: chunk.pageNumber,
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          similarity,
        }));
      }

      const aiResult = await generateOpenAiRagAnswer(query, matchedContexts);
      if (aiResult) {
        const citations: Citation[] = matchedContexts.map((c) => ({
          documentTitle: c.title,
          pageNumber: c.pageNumber,
          chunkIndex: c.chunkIndex,
          snippet: `${c.content.slice(0, 160)}...`,
          similarity: Number(c.similarity.toFixed(2)),
        }));

        return NextResponse.json({
          answer: aiResult.answer,
          citations,
          tokensUsed: aiResult.tokensUsed,
          timestamp: new Date().toISOString(),
        });
      }
    }

    const { answer, citations, tokensUsed } = generateRagResponse(
      query,
      documents || []
    );

    return NextResponse.json({
      answer,
      citations,
      tokensUsed,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: "Failed to generate document response" },
      { status: 500 }
    );
  }
}

