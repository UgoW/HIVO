const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Décalage (ms) entre l'heure murale du fuseau et UTC, à l'instant donné. */
function offsetMs(instant: number, timeZone: string): number {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map((x) => [x.type, Number(x.value)]));
  const wall = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return wall - (instant - (instant % 1000));
}

/**
 * Convertit une heure murale sans fuseau ("2026-01-15 08:00:00") en instant UTC, selon `timeZone`.
 * Pendant l'heure qui n'existe pas au passage à l'heure d'été, le résultat est décalé d'une heure ;
 * pendant l'heure répétée à l'automne, c'est la première occurrence qui est retenue.
 */
export function localDateTimeToUtc(local: string, timeZone: string): Date {
  const m = LOCAL_RE.exec(local.trim());
  if (!m) throw new RangeError(`heure locale invalide : ${local}`);
  const [, y, mo, d, h, mi, s, ms] = m;
  const asUtc = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +(s ?? 0), +(ms ?? "0").padEnd(3, "0"));
  // Deux passes : le décalage dépend de l'instant, que l'on ne connaît qu'approximativement à la première.
  const first = asUtc - offsetMs(asUtc, timeZone);
  return new Date(asUtc - offsetMs(first, timeZone));
}
