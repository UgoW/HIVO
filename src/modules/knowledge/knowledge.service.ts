import { createHash } from "node:crypto";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import type { DataSource } from "typeorm";
import { extractText, getDocumentProxy, getMeta } from "unpdf";
import { HttpError } from "../../shared/http/errors.js";
import type { NamedEmbeddings } from "./embeddings.js";
import { KnowledgeChunk, KnowledgeDocument } from "./knowledge.entity.js";

/** Valeurs fixées à la mise en œuvre (lot 2), ajustables. */
export const KNOWLEDGE = {
  chunkSize: 1000,
  chunkOverlap: 150,
  defaultResults: 5,
  maxResults: 8,
  maxPdfBytes: 30 * 1024 * 1024,
} as const;

export interface DocumentMeta {
  title?: string | null;
  authors?: string | null;
  year?: number | null;
  reference?: string | null;
}

export interface SearchResult {
  chunkId: string;
  documentId: string;
  title: string;
  authors: string | null;
  year: number | null;
  reference: string | null;
  page: number;
  score: number;
  text: string;
}

const toVector = (buf: Buffer) => new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
const fromVector = (v: number[]) => Buffer.from(new Float32Array(v).buffer);

export function createKnowledgeService(deps: { dataSource: DataSource; embeddings: NamedEmbeddings }) {
  const { dataSource, embeddings } = deps;
  const splitter = new RecursiveCharacterTextSplitter({ chunkSize: KNOWLEDGE.chunkSize, chunkOverlap: KNOWLEDGE.chunkOverlap });

  return {
    /**
     * Indexe un PDF : texte page par page, découpage par page (le numéro de page est conservé), vecteurs, puis une
     * seule transaction. Le même fichier n'est jamais indexé deux fois.
     */
    async ingestPdf(bytes: Uint8Array, fileName: string, meta: DocumentMeta = {}): Promise<KnowledgeDocument> {
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (await dataSource.getRepository(KnowledgeDocument).existsBy({ sha256 })) {
        throw new HttpError(409, "Conflict", "Ce document est déjà dans la base documentaire.");
      }

      let pages: string[];
      let pdfTitle: string | null = null;
      try {
        // pdf.js modifie le tableau qu'on lui passe : on lui donne une copie.
        const pdf = await getDocumentProxy(new Uint8Array(bytes));
        pages = (await extractText(pdf, { mergePages: false })).text;
        const info = (await getMeta(pdf)).info as { Title?: unknown };
        pdfTitle = typeof info?.Title === "string" && info.Title.trim() ? info.Title.trim() : null;
      } catch (err) {
        throw new HttpError(400, "Bad Request", `PDF illisible : ${(err as Error).message}`);
      }

      const pieces: { page: number; text: string }[] = [];
      for (const [i, raw] of pages.entries()) {
        const text = raw.replace(/\s+/g, " ").trim();
        if (text) for (const chunk of await splitter.splitText(text)) pieces.push({ page: i + 1, text: chunk });
      }
      if (pieces.length === 0) throw new HttpError(422, "Unprocessable Content", "Aucun texte extractible dans ce PDF (document scanné ?).");

      const vectors = await embeddings.embedDocuments(pieces.map((p) => p.text));
      return dataSource.transaction(async (m) => {
        const doc = await m.save(KnowledgeDocument, {
          title: meta.title?.trim() || pdfTitle || fileName.replace(/\.pdf$/i, ""),
          authors: meta.authors?.trim() || null,
          year: meta.year ?? null,
          reference: meta.reference?.trim() || null,
          fileName,
          sha256,
          pageCount: pages.length,
          chunkCount: pieces.length,
        });
        await m.save(
          KnowledgeChunk,
          pieces.map((p, i) => ({ documentId: doc.id, page: p.page, text: p.text, embedding: fromVector(vectors[i]!), model: embeddings.model })),
        );
        return doc;
      });
    },

    list: () => dataSource.getRepository(KnowledgeDocument).find({ order: { createdAt: "DESC" } }),

    async remove(id: string): Promise<void> {
      const res = await dataSource.transaction((m) => m.delete(KnowledgeDocument, { id }));
      if (!res.affected) throw new HttpError(404, "Not Found", "Document introuvable.");
    },

    /**
     * Recherche par similarité cosinus (les vecteurs sont normalisés : c'est un produit scalaire), sur tous les morceaux.
     * shortcut: calcul en JavaScript sur toute la base à chaque recherche ; à passer à sqlite-vec au-delà d'environ 50 000 morceaux.
     */
    async search(query: string, k: number = KNOWLEDGE.defaultResults): Promise<{ results: SearchResult[]; ignoredOtherModel: number }> {
      const q = await embeddings.embedQuery(query);
      const chunks = await dataSource.getRepository(KnowledgeChunk).find({ relations: { document: true } });
      const comparable = chunks.filter((c) => c.model === embeddings.model);
      const scored = comparable.map((c) => {
        const v = toVector(c.embedding);
        let dot = 0;
        for (let i = 0; i < v.length; i++) dot += v[i]! * q[i]!;
        return { c, score: dot };
      });
      scored.sort((a, b) => b.score - a.score);
      return {
        results: scored.slice(0, Math.min(k, KNOWLEDGE.maxResults)).map(({ c, score }) => ({
          chunkId: c.id,
          documentId: c.documentId,
          title: c.document!.title,
          authors: c.document!.authors,
          year: c.document!.year,
          reference: c.document!.reference,
          page: c.page,
          score: Math.round(score * 1000) / 1000,
          text: c.text,
        })),
        // Morceaux indexés avec un autre modèle : il faudrait réindexer ces documents.
        ignoredOtherModel: chunks.length - comparable.length,
      };
    },
  };
}

export type KnowledgeService = ReturnType<typeof createKnowledgeService>;
