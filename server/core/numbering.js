/**
 * Reference numbering — IN-NVF-2026-0001.
 *
 * A reference is issued at submit, not at draft creation. Drafts are private and often
 * abandoned; burning a number on every "New request" click would leave visible gaps in
 * the series that CS and finance would reasonably read as lost paperwork.
 */

/** Fill {region}, {type}, {year} and a zero-padded {seq:n} in a series pattern. */
export function formatRef(pattern, { region, type, year, seq }) {
  return pattern.replace(/\{(\w+)(?::(\d+))?\}/g, (match, name, pad) => {
    const value = { region, type, year, seq }[name];
    if (value === undefined) return match;
    return pad ? String(value).padStart(Number(pad), '0') : String(value);
  });
}

/**
 * Reserve the next reference. The series rolls over on calendar year, so the first
 * submission of a new year restarts at 0001 rather than continuing the old count.
 */
export function issueRef(store, { region, type = 'NVF', now = new Date() }) {
  const series = store.getNumberSeries(region, type);
  if (!series) throw new Error(`No number series configured for ${region}/${type}.`);

  const year = now.getFullYear();
  if (series.year !== year) {
    const rolled = store.numberSeries.find((s) => s.region === region && s.type === type);
    rolled.year = year;
    rolled.next_seq = 1;
  }

  const taken = store.takeNextSeq(region, type);
  return formatRef(taken.pattern, { region, type, year, seq: taken.seq });
}

/** The reference a draft *would* get — shown on the review card before committing. */
export function previewRef(store, { region, type = 'NVF', now = new Date() }) {
  const series = store.peekNextSeq(region, type);
  if (!series) return null;
  const year = now.getFullYear();
  const seq = series.year === year ? series.seq : 1;
  return formatRef(series.pattern, { region, type, year, seq });
}
