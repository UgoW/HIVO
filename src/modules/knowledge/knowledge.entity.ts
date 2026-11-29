import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, type Relation } from "typeorm";

/** Document de la base documentaire (D60) : un article scientifique en PDF. */
@Entity("knowledge_documents")
export class KnowledgeDocument {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "text" })
  title!: string;

  @Column({ type: "text", nullable: true })
  authors!: string | null;

  @Column({ type: "integer", nullable: true })
  year!: number | null;

  /** DOI ou URL, pour retrouver la source citée. */
  @Column({ type: "text", nullable: true })
  reference!: string | null;

  @Column({ type: "text" })
  fileName!: string;

  /** Empreinte du fichier : le même PDF n'est jamais indexé deux fois. */
  @Index({ unique: true })
  @Column({ type: "text" })
  sha256!: string;

  @Column({ type: "integer" })
  pageCount!: number;

  @Column({ type: "integer" })
  chunkCount!: number;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;
}

/** Morceau de texte d'une page, avec son vecteur (D62). */
@Entity("knowledge_chunks")
export class KnowledgeChunk {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Index()
  @Column({ type: "varchar" })
  documentId!: string;

  @ManyToOne(() => KnowledgeDocument, { onDelete: "CASCADE" })
  @JoinColumn({ name: "documentId" })
  document?: Relation<KnowledgeDocument>;

  /** Numéro de page dans le PDF (à partir de 1), pour citer la page. */
  @Column({ type: "integer" })
  page!: number;

  @Column({ type: "text" })
  text!: string;

  /** Vecteur normalisé, en Float32. */
  @Column({ type: "blob" })
  embedding!: Buffer;

  /** Modèle qui a produit le vecteur : un vecteur d'un autre modèle n'est pas comparable. */
  @Column({ type: "text" })
  model!: string;
}
