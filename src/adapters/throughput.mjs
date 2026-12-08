export const tpsWindowMs = 5000;
export const tpsHistoryMs = 180000;
const bucketCount = tpsHistoryMs / tpsWindowMs;

export function textTokenEstimate(text) {
  let tokens = 0;
  for (const char of text) {
    if (/\s/u.test(char)) continue;
    tokens += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char) ? 0.6 : 0.26;
  }
  return tokens;
}

export function rateNumber(value) {
  return value === 0 ? "0" : value < 10 ? value.toFixed(1) : String(Math.round(value));
}

export function formatTps({ value }) {
  return `${rateNumber(value)} tok/s`;
}

// Each meter belongs to one environment/thread. Only numeric time and token samples are retained.
export function createTpsMeter() {
  const turns = new Map();
  let lastOutputAt = -Infinity, history, historyEnd, revision = 0, historyRevision;
  function getTurn(id, start) {
    if (!turns.has(id)) turns.set(id, { start, through: start, confirmed: [], pending: [], pastPending: 0, total: 0 });
    return turns.get(id);
  }
  function prune(now, activeId) {
    const before = now - tpsHistoryMs - tpsWindowMs;
    for (const [id, turn] of turns) {
      while (turn.pending.length && turn.pending[0].at <= before) turn.pastPending += turn.pending.shift().tokens;
      turn.confirmed = turn.confirmed.filter(sample => sample.at > before);
      if (id !== activeId && !turn.confirmed.length && !turn.pending.length && (turn.end ?? turn.through) <= before) turns.delete(id);
    }
  }
  function addText(id, start, tokens, at) {
    if (!(tokens > 0)) return;
    const turn = getTurn(id, start);
    if (turn.end != null || at <= turn.through) return;
    const tail = turn.pending.at(-1);
    if (tail?.at === at) tail.tokens += tokens;
    else turn.pending.push({ from: at, at, tokens });
    lastOutputAt = Math.max(lastOutputAt, at);
    revision++;
  }
  // Replace the estimates covered by this receipt. Preserve their timing when observed.
  // Without text observations only the interval average is known.
  function settle(turn, at, tokens, final = false) {
    const covered = [], remaining = [];
    for (const sample of turn.pending) (final || sample.at <= at ? covered : remaining).push(sample);
    const weight = covered.reduce((sum, sample) => sum + sample.tokens, turn.pastPending);
    if (tokens > 0 && weight > 0) {
      const span = { start: turn.pastPending ? turn.through : Math.min(covered[0].at, at),
        end: Math.min(covered.at(-1)?.at ?? at, at) };
      for (const sample of covered) {
        const time = Math.min(sample.at, at);
        turn.confirmed.push({ from: time, at: time, tokens: tokens * sample.tokens / weight, span });
      }
    } else if (tokens > 0) {
      // A higher final total may include missed intermediate receipts. Their timing is unknown.
      turn.confirmed.push({ from: final ? turn.start : turn.through, at, tokens });
    }
    if (tokens > 0 && turn.confirmed.length) lastOutputAt = Math.max(lastOutputAt, turn.confirmed.at(-1).at);
    turn.pending = remaining;
    turn.pastPending = 0;
    turn.through = at;
    turn.total += tokens;
    revision++;
  }
  function response(id, start, at, tokens) {
    const turn = getTurn(id, start);
    if (turn.end != null || at <= turn.through) return;
    // Codex reports the last model response, not a monotonically increasing turn counter.
    settle(turn, at, tokens);
  }
  function complete(id, start, at, total) {
    const turn = getTurn(id, start);
    if (turn.end === at && turn.total === total) return;
    if (turn.total > 0 && total !== turn.total && (total < turn.total || turn.end != null)) {
      for (const sample of turn.confirmed) {
        sample.tokens *= total / turn.total;
        sample.span = { start: turn.start, end: at };
      }
      turn.total = total;
    }
    settle(turn, at, total - turn.total, true);
    turn.end = at;
  }
  function rate(end) {
    const start = end - tpsWindowMs;
    let tokens = 0, estimated = false;
    for (const turn of turns.values()) {
      for (const sample of turn.confirmed) {
        if (sample.at <= start || sample.from > end || !sample.tokens) continue;
        const duration = sample.at - sample.from;
        const fraction = duration > 0 ? Math.max(0, Math.min(end, sample.at) - Math.max(start, sample.from)) / duration : 1;
        tokens += sample.tokens * fraction;
        estimated ||= fraction > 0 && (fraction < 1 || sample.span?.start <= start || sample.span?.end > end);
      }
      for (const sample of turn.pending) if (sample.at > start && sample.at <= end) {
        tokens += sample.tokens;
        estimated = true;
      }
    }
    return { value: tokens / (tpsWindowMs / 1000), estimated };
  }
  function chart(now) {
    const end = Math.max(Math.floor(now / tpsWindowMs) * tpsWindowMs, Math.min(lastOutputAt, now));
    if (historyEnd !== end || historyRevision !== revision) {
      const points = Array.from({ length: bucketCount }, (_, i) => rate(end - (bucketCount - 1 - i) * tpsWindowMs));
      history = { points, average: { value: points.reduce((sum, point) => sum + point.value, 0) / bucketCount,
        estimated: points.some(point => point.estimated) } };
      historyEnd = end;
      historyRevision = revision;
    }
    return history;
  }
  return { addText, response, complete, rate, chart, prune,
    get revision() { return revision; },
    get lastOutputAt() { return lastOutputAt; },
    identify(previous, id) {
      if (turns.has(previous) && !turns.has(id)) { turns.set(id, turns.get(previous)); turns.delete(previous); }
    }
  };
}
