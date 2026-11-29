import { Decoder, Stream } from "@garmin/fitsdk";
import type { StreamData } from "../activities/activity.entity.js";

/** Activité extraite d'un fichier FIT, avant enregistrement. */
export interface ParsedActivity {
  externalId: string;
  sport: string;
  subSport: string | null;
  startTime: Date;
  durationSec: number;
  elapsedSec: number | null;
  distanceM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgSpeedMps: number | null;
  maxSpeedMps: number | null;
  elevationGainM: number | null;
  elevationLossM: number | null;
  avgCadenceSpm: number | null;
  calories: number | null;
  stream: StreamData;
}

export class FitParseError extends Error {}

/** Le SDK renvoie des objets dont les champs dépendent du message : on lit chaque valeur avec prudence. */
type FitMesg = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : typeof v === "number" ? String(v) : null);
const date = (v: unknown): Date | null => (v instanceof Date && !Number.isNaN(v.getTime()) ? v : null);

/**
 * En FIT, la cadence de course est comptée pour un seul pied (« foulées par minute »).
 * On la convertit en pas par minute, les deux pieds, en ajoutant la partie fractionnaire si elle existe.
 */
function stepsPerMinute(cadence: unknown, fractional: unknown): number | null {
  const c = num(cadence);
  return c == null ? null : (c + (num(fractional) ?? 0)) * 2;
}

export function parseFitActivity(bytes: Uint8Array): ParsedActivity {
  const decoder = new Decoder(Stream.fromByteArray(bytes));
  if (!decoder.isFIT()) throw new FitParseError("le fichier n'est pas au format FIT");
  if (!decoder.checkIntegrity()) throw new FitParseError("fichier FIT corrompu (contrôle d'intégrité échoué)");

  const { messages, errors } = decoder.read();
  if (errors.length > 0) throw new FitParseError(`lecture FIT impossible : ${String(errors[0])}`);

  const fileId = (messages.fileIdMesgs?.[0] ?? {}) as FitMesg;
  if (fileId.type !== "activity") throw new FitParseError(`fichier FIT de type « ${String(fileId.type ?? "inconnu")} », pas une activité`);

  const sessions = (messages.sessionMesgs ?? []) as FitMesg[];
  // shortcut: un fichier multisport (plusieurs sessions) est réduit à sa première session ; à revoir si le coureur fait du triathlon.
  const session = sessions[0];
  if (!session) throw new FitParseError("aucune session dans le fichier FIT");

  const startTime = date(session.startTime) ?? date(fileId.timeCreated);
  if (!startTime) throw new FitParseError("date de départ absente");
  const durationSec = num(session.totalTimerTime) ?? num(session.totalElapsedTime);
  if (durationSec == null) throw new FitParseError("durée absente");

  // Identifiant FIT d'un fichier : fabricant + produit + numéro de série + date de création.
  const created = date(fileId.timeCreated) ?? startTime;
  const externalId = [str(fileId.manufacturer), str(fileId.product), str(fileId.serialNumber), created.toISOString()]
    .map((p) => p ?? "?")
    .join(":");

  return {
    externalId,
    sport: str(session.sport) ?? "generic",
    subSport: str(session.subSport),
    startTime,
    durationSec,
    elapsedSec: num(session.totalElapsedTime),
    distanceM: num(session.totalDistance),
    avgHr: num(session.avgHeartRate),
    maxHr: num(session.maxHeartRate),
    avgSpeedMps: num(session.enhancedAvgSpeed) ?? num(session.avgSpeed),
    maxSpeedMps: num(session.enhancedMaxSpeed) ?? num(session.maxSpeed),
    elevationGainM: num(session.totalAscent),
    elevationLossM: num(session.totalDescent),
    avgCadenceSpm: stepsPerMinute(session.avgRunningCadence ?? session.avgCadence, session.avgFractionalCadence),
    calories: num(session.totalCalories),
    stream: toStream((messages.recordMesgs ?? []) as FitMesg[], startTime),
  };
}

/** Séries alignées sur le temps écoulé depuis le départ. Les mesures sans horodatage sont ignorées. */
function toStream(records: FitMesg[], startTime: Date): StreamData {
  const stream: StreamData = { t: [], hr: [], speedMps: [], distanceM: [], altitudeM: [], cadenceSpm: [] };
  for (const r of records) {
    const ts = date(r.timestamp);
    if (!ts) continue;
    stream.t.push(Math.round((ts.getTime() - startTime.getTime()) / 1000));
    stream.hr.push(num(r.heartRate));
    stream.speedMps.push(num(r.enhancedSpeed) ?? num(r.speed));
    stream.distanceM.push(num(r.distance));
    stream.altitudeM.push(num(r.enhancedAltitude) ?? num(r.altitude));
    stream.cadenceSpm.push(stepsPerMinute(r.cadence, r.fractionalCadence));
  }
  return stream;
}
