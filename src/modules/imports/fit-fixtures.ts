/** Fabrique de fichiers FIT pour les tests, avec l'encodeur officiel de Garmin. */
import { Encoder, Profile } from "@garmin/fitsdk";

const { FILE_ID, RECORD, SESSION, ACTIVITY } = Profile.MesgNum as Record<"FILE_ID" | "RECORD" | "SESSION" | "ACTIVITY", number>;

export interface RunFixture {
  start: Date;
  durationSec: number;
  avgHr?: number;
  /** Numéro de série de la montre : change l'identifiant FIT du fichier. */
  serialNumber?: number;
  /** Date de création du fichier, utilisée dans l'identifiant FIT (par défaut : `start`). */
  timeCreated?: Date;
  speedMps?: number;
  /** Cadence FIT, pour un seul pied (foulées par minute). */
  cadence?: number;
  fileType?: "activity" | "workout";
  withSession?: boolean;
}

export function encodeRun(f: RunFixture): Uint8Array {
  const e = new Encoder();
  // Le type `Mesg` du SDK n'énumère pas les champs par message : on passe des objets simples.
  const write = (mesgNum: number, mesg: Record<string, unknown>) => e.onMesg(mesgNum, mesg as Parameters<Encoder["onMesg"]>[1]);
  const hr = f.avgHr ?? 150;
  const speed = f.speedMps ?? 3;
  const cadence = f.cadence ?? 85;
  const at = (s: number) => new Date(f.start.getTime() + s * 1000);

  write(FILE_ID, {
    manufacturer: "garmin",
    product: 1,
    serialNumber: f.serialNumber ?? 3_000_000_001,
    timeCreated: f.timeCreated ?? f.start,
    type: f.fileType ?? "activity",
  });
  for (let s = 0; s <= f.durationSec; s += 10) {
    write(RECORD, {
      timestamp: at(s),
      heartRate: hr,
      distance: s * speed,
      enhancedSpeed: speed,
      enhancedAltitude: 100,
      cadence,
    });
  }
  if (f.withSession !== false) {
    write(SESSION, {
      timestamp: at(f.durationSec),
      startTime: f.start,
      sport: "running",
      subSport: "generic",
      totalElapsedTime: f.durationSec,
      totalTimerTime: f.durationSec,
      totalDistance: f.durationSec * speed,
      avgHeartRate: hr,
      maxHeartRate: hr + 10,
      enhancedAvgSpeed: speed,
      enhancedMaxSpeed: speed + 0.5,
      totalAscent: 42,
      totalDescent: 40,
      avgCadence: cadence,
      avgFractionalCadence: 0.5,
      totalCalories: 500,
    });
  }
  write(ACTIVITY, { timestamp: at(f.durationSec), numSessions: 1, type: "manual", event: "activity", eventType: "stop" });
  return e.close();
}
