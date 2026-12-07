import { NextResponse } from "next/server";
import { DocumentItem, DocumentChunk } from "@/lib/types";
import { getPool, isDatabaseConfigured, createOpenAiEmbedding } from "@/lib/db";

function generateDynamicDocuments(): DocumentItem[] {
  const now = new Date();
  const relDate = (daysAgo: number) => {
    const d = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
    return d.toISOString().split("T")[0];
  };

  return [
    {
      id: "doc-1",
      title: "Next.js 15 App Router & Server Actions Architecture",
      fileName: "nextjs15_technical_whitepaper.pdf",
      fileSize: "1.4 MB",
      tokenCount: 4200,
      uploadedAt: relDate(1),
      chunks: [
        {
          id: "chunk-1-1",
          documentId: "doc-1",
          chunkIndex: 1,
          pageNumber: 2,
          content:
            "Next.js 15 App Router standardizes React Server Components (RSC) by default. RSCs execute strictly on the server during the build or request lifecycle, streaming HTML fragments to the client via React's Suspense boundary without transmitting JavaScript bundle weight for static view logic.",
        },
        {
          id: "chunk-1-2",
          documentId: "doc-1",
          chunkIndex: 2,
          pageNumber: 4,
          content:
            "Server Actions in Next.js 15 replace legacy API route mutation pipelines. Annotated with 'use server', they allow asynchronous functions to be invoked directly from client components or HTML forms, featuring automated CSRF tokens, progressive enhancement, and instant revalidation through revalidatePath and revalidateTag.",
        },
      ],
    },
    {
      id: "doc-2",
      title: "Distributed Systems Idempotency & Webhook Security Guide",
      fileName: "webhook_security_and_idempotency.pdf",
      fileSize: "840 KB",
      tokenCount: 3100,
      uploadedAt: relDate(3),
      chunks: [
        {
          id: "chunk-2-1",
          documentId: "doc-2",
          chunkIndex: 1,
          pageNumber: 1,
          content:
            "Webhook listeners in production must verify cryptographic HMAC signatures transmitted in request headers (e.g., stripe-signature or x-hub-signature-256). The raw request body must be read as an unmodified buffer before JSON parsing to avoid signature calculation mismatches.",
        },
      ],
    },
    {
      id: "doc-3",
      title: "Vector Search pgvector HNSW Indexing Strategy",
      fileName: "pgvector_hnsw_indexes.pdf",
      fileSize: "620 KB",
      tokenCount: 2400,
      uploadedAt: relDate(6),
      chunks: [
        {
          id: "chunk-3-1",
          documentId: "doc-3",
          chunkIndex: 1,
          pageNumber: 1,
          content:
            "Hierarchical Navigable Small World (HNSW) graphs in pgvector achieve logarithmic query complexity with near-perfect cosine similarity recall compared to inverted file flat (IVFFlat) indexes.",
        },
      ],
    },
  ];
}

let serverDocs: DocumentItem[] = generateDynamicDocuments();

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function parseFileSizeBytes(fileSize: unknown, fallbackLen: number): number {
  if (typeof fileSize === "number" && Number.isFinite(fileSize)) return Math.round(fileSize);
  if (typeof fileSize === "string") {
    const num = parseFloat(fileSize);
    if (!Number.isNaN(num)) {
      return fileSize.toUpperCase().includes("MB") ? Math.round(num * 1024 * 1024) : Math.round(num * 1024);
    }
  }
  return Math.max(512, fallbackLen);
}

export async function GET() {
  let docs = [...serverDocs];

  if (isDatabaseConfigured()) {
    const pool = getPool();
    if (pool) {
      try {
        const docRes = await pool.query<{
          id: string;
          title: string;
          file_name: string;
          file_size: number;
          token_count: number;
          uploaded_at: Date;
        }>(
          "SELECT id, title, file_name, file_size, token_count, uploaded_at FROM public.documents ORDER BY uploaded_at DESC LIMIT 100"
        );
        if (docRes.rows.length > 0) {
          const docIds = docRes.rows.map((r) => r.id);
          const chunkRes = await pool.query<{
            id: string;
            document_id: string;
            chunk_index: number;
            page_number: number;
            content: string;
          }>(
            "SELECT id, document_id, chunk_index, page_number, content FROM public.document_chunks WHERE document_id = ANY($1::uuid[]) ORDER BY chunk_index ASC",
            [docIds]
          );
          const chunksByDoc = new Map<string, DocumentChunk[]>();
          for (const c of chunkRes.rows) {
            const list = chunksByDoc.get(c.document_id) || [];
            list.push({
              id: c.id,
              documentId: c.document_id,
              chunkIndex: c.chunk_index,
              pageNumber: c.page_number,
              content: c.content,
            });
            chunksByDoc.set(c.document_id, list);
          }
          docs = docRes.rows.map((d) => ({
            id: d.id,
            title: d.title,
            fileName: d.file_name,
            fileSize: formatFileSize(d.file_size),
            tokenCount: d.token_count,
            uploadedAt: new Date(d.uploaded_at).toISOString().split("T")[0],
            chunks: chunksByDoc.get(d.id) || [],
          }));
        }
      } catch (dbErr) {
        console.warn("[Documents API] Database query error, using in-memory:", (dbErr as Error).message);
      }
    }
  }

  const totalTokens = docs.reduce((acc, d) => acc + d.tokenCount, 0);
  const totalChunks = docs.reduce((acc, d) => acc + d.chunks.length, 0);

  return NextResponse.json({
    success: true,
    count: docs.length,
    totalTokens,
    totalChunks,
    documents: docs,
    syncedAt: new Date().toISOString(),
  });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (!body.title || !body.fileName) {
      return NextResponse.json(
        { error: "Title and fileName are required" },
        { status: 400 }
      );
    }

    const content = body.content || body.title;
    const estimatedTokens = Math.max(150, Math.round(content.length / 4));

    const newDoc: DocumentItem = {
      id: `doc-${Date.now()}`,
      title: body.title,
      fileName: body.fileName,
      fileSize: body.fileSize || `${(content.length / 1024).toFixed(1)} KB`,
      tokenCount: estimatedTokens,
      uploadedAt: new Date().toISOString().split("T")[0],
      chunks: [
        {
          id: `chunk-${Date.now()}-1`,
          documentId: `doc-${Date.now()}`,
          chunkIndex: 1,
          pageNumber: 1,
          content: content.substring(0, 500),
        },
      ],
    };

    serverDocs = [newDoc, ...serverDocs];

    if (isDatabaseConfigured()) {
      const pool = getPool();
      if (pool) {
        try {
          const sizeBytes = parseFileSizeBytes(body.fileSize, content.length);
          const docInsert = await pool.query<{ id: string }>(
            "INSERT INTO public.documents (title, file_name, file_size, token_count) VALUES ($1, $2, $3, $4) RETURNING id",
            [newDoc.title, newDoc.fileName, sizeBytes, newDoc.tokenCount]
          );
          const dbDocId = docInsert.rows[0]?.id;
          if (dbDocId) {
            newDoc.id = dbDocId;
            for (const chunk of newDoc.chunks) {
              chunk.documentId = dbDocId;
              const embedding = await createOpenAiEmbedding(chunk.content);
              if (embedding) {
                const vecLiteral = `[${embedding.join(",")}]`;
                await pool.query(
                  "INSERT INTO public.document_chunks (document_id, chunk_index, content, page_number, token_length, embedding) VALUES ($1, $2, $3, $4, $5, $6::vector)",
                  [dbDocId, chunk.chunkIndex, chunk.content, chunk.pageNumber, estimatedTokens, vecLiteral]
                );
              } else {
                await pool.query(
                  "INSERT INTO public.document_chunks (document_id, chunk_index, content, page_number, token_length) VALUES ($1, $2, $3, $4, $5)",
                  [dbDocId, chunk.chunkIndex, chunk.content, chunk.pageNumber, estimatedTokens]
                );
              }
            }
          }
        } catch (dbErr) {
          console.warn("[Documents API] Database insert error, stored in memory:", (dbErr as Error).message);
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: "Document ingested and vectorized",
      document: newDoc,
    });
  } catch (error) {
    return NextResponse.json({ error: "Ingestion failed" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "Missing document id" }, { status: 400 });
  }

  serverDocs = serverDocs.filter((d) => d.id !== id);

  if (isDatabaseConfigured() && UUID_REGEX.test(id)) {
    const pool = getPool();
    if (pool) {
      try {
        await pool.query("DELETE FROM public.documents WHERE id = $1", [id]);
      } catch (dbErr) {
        console.warn("[Documents API] Database delete error:", (dbErr as Error).message);
      }
    }
  }

  return NextResponse.json({
    success: true,
    message: "Document deleted from vector vault",
    remainingCount: serverDocs.length,
  });
}

