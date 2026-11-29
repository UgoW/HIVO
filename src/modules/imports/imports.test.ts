import { readdirSync } from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import yazl from "yazl";
import { createTestApp } from "../../test-utils.js";
import { Activity, ActivityStream } from "../activities/activity.entity.js";
import { encodeRun } from "./fit-fixtures.js";
import { RawImport } from "./raw-import.entity.js";
import { DEFAULT_IMPORT_LIMITS, UPLOAD_DIR } from "./upload.js";

const start = new Date("2026-01-15T07:00:00Z");
const uploadsDir = UPLOAD_DIR;

function zipOf(entries: Record<string, Uint8Array | string>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const [name, content] of Object.entries(entries)) zip.addBuffer(Buffer.from(content), name);
  zip.end();
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    zip.outputStream.on("data", (c: Buffer) => chunks.push(c));
    zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

describe("import FIT (D19, D22, D23)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    // Limite de décompression réduite à 1 Mo pour tester la protection sans fabriquer une archive de 500 Mo.
    t = await createTestApp({}, { importLimits: { ...DEFAULT_IMPORT_LIMITS, maxZipUncompressedBytes: 1024 * 1024 } });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.dataSource.query("DELETE FROM raw_imports");
    await t.dataSource.query("DELETE FROM activities");
  });

  const upload = (files: { name: string; content: Uint8Array | Buffer }[]) => {
    let req = request(t.app).post("/api/v1/imports/fit");
    for (const f of files) req = req.attach("files", Buffer.from(f.content), f.name);
    return req;
  };
  const count = (entity: Function) => t.dataSource.getRepository(entity).count();

  it("importe un .fit : activité, séries et donnée brute", async () => {
    const res = await upload([{ name: "sortie.fit", content: encodeRun({ start, durationSec: 3000 }) }]);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ processed: 1, duplicate: 0, failed: 0, ignored: 0 });

    const activity = await t.dataSource.getRepository(Activity).findOneByOrFail({ id: res.body.results[0].activityId });
    expect(activity.startTime.toISOString()).toBe(start.toISOString()); // relu depuis SQLite, toujours en UTC
    expect(activity.durationSec).toBe(3000);
    const stream = await t.dataSource.getRepository(ActivityStream).findOneByOrFail({ activityId: activity.id });
    expect(stream.data.t).toHaveLength(301);

    const raw = await request(t.app).get(`/api/v1/imports/${res.body.results[0].rawImportId}`);
    expect(raw.status).toBe(200);
    expect(raw.body).toMatchObject({ status: "processed", source: "fit", originalName: "sortie.fit", activityId: activity.id });
    expect(readdirSync(t.config.RAW_STORAGE_DIR).some((f) => f.endsWith(".fit"))).toBe(true);
  });

  it("le même fichier envoyé deux fois n'est importé qu'une fois", async () => {
    const fit = encodeRun({ start, durationSec: 3000 });
    const first = await upload([{ name: "a.fit", content: fit }]);
    const second = await upload([{ name: "a-copie.fit", content: fit }]);
    expect(second.body.results[0]).toMatchObject({ status: "duplicate", activityId: first.body.results[0].activityId });
    expect(await count(Activity)).toBe(1);
    expect(await count(RawImport)).toBe(1);
  });

  describe("doublons entre fichiers différents (correction 7)", () => {
    it("même sortie, autre fichier (départ à 20 s, durée à 1 %) : une activité, deux données brutes", async () => {
      await upload([{ name: "montre.fit", content: encodeRun({ start, durationSec: 3000 }) }]);
      const other = encodeRun({ start: new Date(start.getTime() + 20_000), durationSec: 3030, serialNumber: 99 });
      const res = await upload([{ name: "autre.fit", content: other }]);
      expect(res.body.results[0].status).toBe("duplicate");
      expect(await count(Activity)).toBe(1);
      expect(await count(RawImport)).toBe(2);
    });

    it("deux sorties le même jour à 2 h d'intervalle restent deux activités", async () => {
      const res = await upload([
        { name: "matin.fit", content: encodeRun({ start, durationSec: 3000 }) },
        { name: "midi.fit", content: encodeRun({ start: new Date(start.getTime() + 2 * 3600_000), durationSec: 3000, serialNumber: 7 }) },
      ]);
      expect(res.body.summary.processed).toBe(2);
      expect(await count(Activity)).toBe(2);
    });

    it("départs proches mais durées très différentes : deux activités", async () => {
      await upload([{ name: "a.fit", content: encodeRun({ start, durationSec: 3000 }) }]);
      const res = await upload([{ name: "b.fit", content: encodeRun({ start: new Date(start.getTime() + 30_000), durationSec: 1200, serialNumber: 8 }) }]);
      expect(res.body.results[0].status).toBe("processed");
    });
  });

  it("un fichier illisible est conservé en échec, sans bloquer les autres", async () => {
    const res = await upload([
      { name: "abime.fit", content: new TextEncoder().encode("pas du FIT") },
      { name: "ok.fit", content: encodeRun({ start, durationSec: 600 }) },
    ]);
    expect(res.body.summary).toMatchObject({ processed: 1, failed: 1 });
    expect(res.body.results[0].error).toMatch(/pas au format FIT/);
  });

  it("zip : importe les .fit et ignore le reste", async () => {
    const zip = await zipOf({
      "Activities/a.fit": encodeRun({ start, durationSec: 600 }),
      "Activities/B.FIT": encodeRun({ start: new Date(start.getTime() + 86_400_000), durationSec: 600, serialNumber: 5 }),
      "lisez-moi.txt": "texte",
    });
    const res = await upload([{ name: "export.zip", content: zip }]);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ processed: 2, duplicate: 0, failed: 0, ignored: 1 });
  });

  describe("limites d'upload (revue, point 9)", () => {
    it("un .fit de 11 Mo est refusé (413) et rien n'est importé", async () => {
      const res = await upload([
        { name: "ok.fit", content: encodeRun({ start, durationSec: 600 }) },
        { name: "enorme.fit", content: Buffer.alloc(11 * 1024 * 1024) },
      ]);
      expect(res.status).toBe(413);
      expect(res.type).toBe("application/problem+json");
      expect(await count(Activity)).toBe(0); // vérification avant tout import
    });

    it("zip qui dépasse la limite de décompression : 413 sans décompresser", async () => {
      const zip = await zipOf({ "bombe.bin": Buffer.alloc(2 * 1024 * 1024) }); // ~2 Ko compressé, 2 Mo décompressé
      expect(zip.length).toBeLessThan(50_000);
      const res = await upload([{ name: "bombe.zip", content: zip }]);
      expect(res.status).toBe(413);
    });

    it("zip avec un chemin ../ : archive refusée (400)", async () => {
      const zip = await zipOf({ "aa/x.fit": encodeRun({ start, durationSec: 60 }) });
      // yazl refuse « .. » : on remplace « aa » par « .. » directement dans les octets (même longueur).
      const evil = Buffer.from(zip.toString("latin1").replaceAll("aa/x.fit", "../x.fit"), "latin1");
      const res = await upload([{ name: "piege.zip", content: evil }]);
      expect(res.status).toBe(400);
      expect(res.body.detail).toMatch(/invalid relative path/);
      expect(await count(Activity)).toBe(0);
    });

    it("trop de fichiers dans une requête : 413", async () => {
      const app = await createTestApp({}, { importLimits: { ...DEFAULT_IMPORT_LIMITS, maxFiles: 2 } });
      let req = request(app.app).post("/api/v1/imports/fit");
      for (const n of ["a", "b", "c"]) req = req.attach("files", Buffer.from("x"), `${n}.fit`);
      expect((await req).status).toBe(413);
      await app.close();
    });

    it("les fichiers temporaires sont supprimés, même après un refus", () => {
      expect(readdirSync(uploadsDir)).toEqual([]);
    });
  });

  it("GET /imports/:id : 404 pour un import inconnu, 400 pour un identifiant mal formé", async () => {
    expect((await request(t.app).get("/api/v1/imports/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await request(t.app).get("/api/v1/imports/pas-un-uuid")).status).toBe(400);
  });
});
