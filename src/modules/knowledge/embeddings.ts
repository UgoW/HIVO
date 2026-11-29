import { Embeddings } from "@langchain/core/embeddings";
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

/** Embeddings avec le nom du modèle : on ne compare que des vecteurs d'un même modèle. */
export abstract class NamedEmbeddings extends Embeddings {
  abstract readonly model: string;
}

const BATCH_SIZE = 16;

/**
 * Embeddings locaux multilingual-e5 (D61, D67), calculés dans le processus par transformers.js.
 * Les modèles e5 attendent un préfixe : « passage: » pour les documents, « query: » pour les questions.
 * Le modèle (environ 120 Mo) est téléchargé au premier usage, puis lu depuis cacheDir.
 */
export class E5Embeddings extends NamedEmbeddings {
  readonly model: string;
  private extractor: Promise<FeatureExtractionPipeline> | null = null;

  constructor(private readonly opts: { model: string; cacheDir: string }) {
    super({});
    this.model = opts.model;
  }

  private load(): Promise<FeatureExtractionPipeline> {
    env.cacheDir = this.opts.cacheDir;
    this.extractor ??= pipeline("feature-extraction", this.opts.model, { dtype: "q8" }) as Promise<FeatureExtractionPipeline>;
    return this.extractor;
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const output = await extractor(texts.slice(i, i + BATCH_SIZE), { pooling: "mean", normalize: true });
      vectors.push(...(output.tolist() as number[][]));
    }
    return vectors;
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts.map((t) => `passage: ${t}`));
  }

  async embedQuery(text: string): Promise<number[]> {
    return (await this.embed([`query: ${text}`]))[0]!;
  }
}

/**
 * Embeddings factices et déterministes pour les tests : sac de mots haché sur 256 dimensions, normalisé.
 * Deux textes qui partagent des mots ont des vecteurs proches ; aucun téléchargement.
 */
export class FakeEmbeddings extends NamedEmbeddings {
  readonly model = "fake-bag-of-words";

  constructor() {
    super({});
  }

  private vector(text: string): number[] {
    const v = new Array<number>(256).fill(0);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      let h = 0;
      for (const c of word) h = (h * 31 + c.codePointAt(0)!) >>> 0;
      v[h % 256]! += 1;
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }

  async embedQuery(text: string): Promise<number[]> {
    return this.vector(text);
  }
}
