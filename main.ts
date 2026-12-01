import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';

interface EventAttrs {
  scope?: string[];
  type?: string;
  canonical_name?: string;
  aliases?: string[];
  epistemic_status?: string;
  pinned?: boolean;
  superseded_by?: string | null;
  resolved_at?: string | null;
  user_edited?: boolean;
  participants?: string[];
  speaker?: string;
}

interface MemEvent {
  id: string;
  owner: string;
  sequence: number;
  role: string;
  content: string;
  session_id?: string;
  timestamp?: string;
  time_raw?: string;
  attributes?: EventAttrs;
}

interface MemRequest {
  query?: string;
  user: string;
  scope?: string[];
  budget?: { top_k?: number; max_context_chars?: number; maxBeliefs?: number };
  query_invocation_id?: string;
  output_format?: string;
}

interface CaseInput {
  events: MemEvent[];
  request: MemRequest;
}

const STOP = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'must', 'shall', 'can', 'to', 'of', 'in',
  'on', 'at', 'by', 'for', 'with', 'from', 'as', 'into', 'through',
  'about', 'above', 'below', 'between', 'under', 'over', 'against',
  'during', 'before', 'after', 'without', 'within', 'along', 'following',
  'across', 'behind', 'beyond', 'plus', 'except', 'but', 'up', 'down',
  'out', 'off', 'around', 'near', 'and', 'or', 'not', 'no', 'nor', 'so',
  'yet', 'both', 'either', 'neither', 'than', 'too', 'very', 'just',
  'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how',
  'all', 'any', 'each', 'few', 'more', 'most', 'other', 'some', 'such',
  'this', 'that', 'these', 'those', 'i', 'me', 'my', 'we', 'our', 'you',
  'your', 'he', 'him', 'his', 'she', 'her', 'it', 'its', 'they', 'them',
  'their', 'ok', 'okay', 'well', 'basically', 'honestly', 'really',
  'actually', 'like', 'ugh', 'tell', 'give', 'want', 'need', 'think',
  'thinking', 'know', 'also', 'even', 'still', 'only', 'much', 'many',
  'here', 'there', 'then', 'now', 'way', 'make', 'made', 'get', 'got',
  'go', 'going', 'see', 'say', 'said', 'let', 'put', 'set', 'take',
  'keep', 'try', 'trying', 'mean', 'seems', 'something', 'anything',
  'everything', 'nothing', 'someone', 'anyone', 'please', 'thanks',
]);

// Generic framing words that should not trigger retrieval by themselves
const GENERIC = new Set([
  'use', 'used', 'using', 'uses', 'pattern', 'patterns', 'setup',
  'config', 'configure', 'configured', 'configuration', 'strategy',
  'approach', 'handle', 'handling', 'handles', 'structure', 'structured',
  'layer', 'system', 'systems', 'service', 'services', 'project', 'work',
  'working', 'style', 'mode', 'open', 'new', 'good', 'best', 'right',
  'overview', 'summarize', 'summary', 'list', 'option', 'options',
  'menu', 'recommendation', 'recommend', 'suggest', 'explain', 'question',
  'questions', 'decision', 'decisions', 'preference', 'preferences',
  'tool', 'tools', 'stack', 'migration', 'migrate', 'rule', 'rules',
  'data', 'code', 'codebase', 'user', 'story', 'instead', 'rather',
  'replace', 'replaced', 'next', 'current', 'currently', 'these', 'days',
  'backstory', 'sprint', 'unresolved', 'evaluate', 'evaluating', 'report',
  'across', 'given', 'catch', 'catches', 'chain', 'rather', 'based',
  'write', 'writes', 'wrote', 'written',
]);

// General semantic concept bridges for conversational/retrieval queries
const CONCEPT_GROUPS: string[][] = [
  ['live', 'lives', 'living', 'reside', 'resides', 'residing', 'city', 'town', 'hometown', 'residence', 'moved', 'move', 'relocate', 'relocated', 'settled'],
  ['job', 'occupation', 'profession', 'career', 'employer', 'company', 'hired', 'role'],
  ['hobby', 'hobbies', 'pastime', 'leisure'],
  ['pet', 'pets', 'dog', 'cat', 'puppy', 'kitten'],
  ['birthday', 'born', 'birth', 'age'],
  ['allergy', 'allergic', 'allergies', 'diet', 'dietary'],
  ['trip', 'vacation', 'travel', 'flight', 'flew', 'fly', 'visited'],
  ['depend', 'depends', 'dependency', 'dependencies', 'require', 'requires'],
  ['fail', 'fails', 'failure', 'failing', 'error', 'errors', 'exception', 'exceptions'],
  ['deploy', 'deploys', 'deployment', 'deployments', 'release', 'rollout', 'rolling'],
  ['test', 'tests', 'testing', 'spec', 'specs', 'unit'],
  ['lint', 'linting', 'linter', 'formatter', 'formatting'],
  ['auth', 'authentication', 'authorize', 'authorization', 'login', 'session'],
  ['db', 'database', 'databases', 'storage', 'store'],
];

const WORD_TO_CONCEPTS = new Map<string, number[]>();
for (let i = 0; i < CONCEPT_GROUPS.length; i++) {
  for (const w of CONCEPT_GROUPS[i]) {
    const arr = WORD_TO_CONCEPTS.get(w) ?? [];
    arr.push(i);
    WORD_TO_CONCEPTS.set(w, arr);
  }
}

function stem(w: string): string {
  if (w.length <= 4) return w;
  if (w.endsWith('ies') && w.length > 5) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 6) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 5) return w.slice(0, -2);
  if ((w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes') || w.endsWith('sses')) && w.length > 5) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 4) return w.slice(0, -1);
  return w;
}

function tokenize(text: string): string[] {
  if (!text) return [];
  const raw = text.match(/[A-Za-z0-9]+/g) ?? [];
  return raw.map((tok) => tok.toLowerCase());
}

function squashDupes(w: string): string {
  return w.replace(/(.)\1+/g, '$1');
}

function hasDigit(w: string): boolean {
  return /\d/.test(w);
}

// Optimal string alignment (Damerau-Levenshtein) distance with early cutoff
function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  const dp: number[][] = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) dp[i][0] = i;
  for (let j = 0; j <= lb; j++) dp[0][j] = j;
  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist && i < la) {
      // cannot early-exit safely because transposition could reduce? No, monotonic except +/-1
    }
  }
  return dp[la][lb];
}

function fuzzyMatch(q: string, t: string): number {
  if (q === t) return 1.0;
  const sq = stem(q);
  const st = stem(t);
  if (sq === st && sq.length >= 3) return 0.95;

  // Never fuzzy-match tokens containing digits (e.g. k8s vs k9s, v1 vs v2)
  if (hasDigit(q) || hasDigit(t)) return 0;

  // Double-letter collapse (e.g. eror <-> error, reedis <-> redis, moongoose <-> mongoose)
  if (q.length >= 4 && t.length >= 4 && q[0] === t[0] && q[q.length - 1] === t[t.length - 1]) {
    if (squashDupes(q) === squashDupes(t)) return 0.88;
  }

  // Strict Damerau-Levenshtein (distance 1) for longer words with same initial character
  const maxLen = Math.max(q.length, t.length);
  if (maxLen >= 6 && q[0] === t[0] && Math.abs(q.length - t.length) <= 1) {
    const d = damerauLevenshtein(q, t, 1);
    if (d <= 1) return 0.85;
  }
  return 0;
}

function isInScope(attrs: EventAttrs, reqScope: string[]): boolean {
  const sc = attrs.scope;
  if (!sc || sc.length === 0) return true;
  if (sc.includes('user:universal')) return false;
  if (!reqScope || reqScope.length === 0) return true;
  return sc.some((s) => reqScope.includes(s));
}

function isEligible(ev: MemEvent, req: MemRequest): boolean {
  if (ev.owner !== req.user) return false;
  const a = ev.attributes ?? {};
  const es = a.epistemic_status;
  if (es === 'superseded' || es === 'archived' || es === 'retracted' || es === 'invalidated') return false;
  if (a.superseded_by) return false;
  if (a.resolved_at) return false;
  if (a.type === 'open_question') return false;
  if (a.pinned === true) return false;
  return isInScope(a, req.scope ?? []);
}

function isInDomainAnyStatus(ev: MemEvent, req: MemRequest): boolean {
  if (ev.owner !== req.user) return false;
  const a = ev.attributes ?? {};
  const sc = a.scope;
  if (!sc || sc.length === 0) return true;
  if (sc.includes('user:universal')) return false;
  const rsc = req.scope ?? [];
  if (rsc.length === 0) return true;
  return sc.some((s) => rsc.includes(s));
}

interface IndexedEvent {
  ev: MemEvent;
  eligible: boolean;
  inDomain: boolean;
  cnTokens: string[];
  aliasPhrases: string[];
  aliasTokens: string[];
  contentTokens: string[];
  allSpecificTokens: Set<string>;
}

function buildIndex(ev: MemEvent, req: MemRequest): IndexedEvent {
  const a = ev.attributes ?? {};
  const cnTokens = tokenize((a.canonical_name ?? '').replace(/_/g, ' '));
  const aliasPhrases = (a.aliases ?? []).map((x) => x.toLowerCase().trim()).filter(Boolean);
  const aliasTokens: string[] = [];
  for (const ph of aliasPhrases) {
    for (const t of tokenize(ph)) aliasTokens.push(t);
  }
  const contentTokens = tokenize(ev.content);
  const allSpecificTokens = new Set<string>();
  for (const t of [...cnTokens, ...aliasTokens, ...contentTokens]) {
    if (!STOP.has(t)) allSpecificTokens.add(t);
  }
  return {
    ev,
    eligible: isEligible(ev, req),
    inDomain: isInDomainAnyStatus(ev, req),
    cnTokens,
    aliasPhrases,
    aliasTokens,
    contentTokens,
    allSpecificTokens,
  };
}

function solve(input: CaseInput): string[] {
  const req = input.request;
  const query = (req.query ?? '').trim();
  if (!query) return [];

  const topK = req.budget?.top_k ?? 10;
  const userEvents = input.events.filter((e) => e.owner === req.user);
  if (userEvents.length === 0) return [];

  const reqScope = req.scope ?? [];

  // Respect maxBeliefs budget when pinned beliefs already consume all belief slots
  if (typeof req.budget?.maxBeliefs === 'number') {
    const pinnedActiveCount = userEvents.filter((e) => {
      const a = e.attributes ?? {};
      if (a.pinned !== true) return false;
      if (a.epistemic_status === 'superseded' || a.epistemic_status === 'archived') return false;
      if (a.superseded_by || a.resolved_at || a.type === 'open_question') return false;
      const sc = a.scope ?? [];
      if (sc.length === 0 || sc.includes('user:universal') || reqScope.length === 0) return true;
      return sc.some((s) => reqScope.includes(s));
    }).length;
    if (req.budget.maxBeliefs <= pinnedActiveCount) return [];
  }

  const byId = new Map<string, MemEvent>();
  for (const e of userEvents) byId.set(e.id, e);

  const indexed = userEvents.map((e) => buildIndex(e, req));
  const idxById = new Map<string, IndexedEvent>();
  for (const it of indexed) idxById.set(it.ev.id, it);

  // Resolve terminal successor for superseded events
  const terminalOf = new Map<string, IndexedEvent | null>();
  for (const it of indexed) {
    const a = it.ev.attributes ?? {};
    if (a.epistemic_status === 'superseded' || a.superseded_by) {
      let cur: MemEvent | undefined = it.ev;
      const seen = new Set<string>();
      while (cur && cur.attributes?.superseded_by && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = byId.get(cur.attributes.superseded_by);
      }
      if (cur && cur.id !== it.ev.id) {
        const termIdx = idxById.get(cur.id) ?? null;
        terminalOf.set(it.ev.id, termIdx);
      } else {
        terminalOf.set(it.ev.id, null);
      }
    }
  }

  // Compute IDF over user events for specific tokens
  const df = new Map<string, number>();
  for (const it of indexed) {
    for (const t of it.allSpecificTokens) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  const N = userEvents.length;
  const idf = (t: string): number => {
    const d = df.get(t) ?? 0;
    return Math.log(1 + (N - d + 0.5) / (d + 0.5)) + 0.5;
  };

  const rawQueryTokens = tokenize(query);
  const queryLower = query.toLowerCase();
  const specificQueryTokens = Array.from(new Set(rawQueryTokens.filter((t) => !STOP.has(t) && t.length > 1)));
  if (specificQueryTokens.length === 0) return [];

  // Build concept set from query tokens
  const queryConcepts = new Set<number>();
  for (const qt of specificQueryTokens) {
    for (const c of WORD_TO_CONCEPTS.get(qt) ?? []) queryConcepts.add(c);
    for (const c of WORD_TO_CONCEPTS.get(stem(qt)) ?? []) queryConcepts.add(c);
  }

  // Score an IndexedEvent
  interface MatchDetail {
    score: number;
    strongAnchor: boolean; // matched canonical_name or whole alias phrase or >=2 specific tokens
    specificHits: number;
  }

  function scoreEvent(it: IndexedEvent): MatchDetail {
    let score = 0;
    let strongAnchor = false;
    let specificHits = 0;

    // Whole alias phrase match (or all non-stop tokens of a 1-token alias)
    for (const ph of it.aliasPhrases) {
      if (ph.length >= 2) {
        const escaped = ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(queryLower)) {
          const phToks = tokenize(ph).filter((t) => !STOP.has(t));
          const bonus = phToks.some((t) => !GENERIC.has(t)) ? 4.5 : 1.5;
          score += bonus;
          if (phToks.some((t) => !GENERIC.has(t))) {
            strongAnchor = true;
            specificHits += 1;
          }
        }
      }
    }

    const cnSet = it.cnTokens.filter((t) => !STOP.has(t));
    const alSet = it.aliasTokens.filter((t) => !STOP.has(t));
    const ctSet = it.contentTokens.filter((t) => !STOP.has(t));
    const singleWordAliases = it.aliasPhrases
      .map((ph) => tokenize(ph).filter((t) => !STOP.has(t)))
      .filter((toks) => toks.length === 1)
      .map((toks) => toks[0]);

    // Check canonical_name match
    let cnHits = 0;
    for (const qt of specificQueryTokens) {
      let bestCn = 0;
      let bestAl = 0;
      let bestSingleAl = 0;
      let bestCt = 0;

      for (const t of cnSet) bestCn = Math.max(bestCn, fuzzyMatch(qt, t));
      for (const t of alSet) bestAl = Math.max(bestAl, fuzzyMatch(qt, t));
      for (const t of singleWordAliases) bestSingleAl = Math.max(bestSingleAl, fuzzyMatch(qt, t));
      for (const t of ctSet) bestCt = Math.max(bestCt, fuzzyMatch(qt, t));

      const isGen = GENERIC.has(qt);
      const wIdf = isGen ? 0.25 : idf(qt);

      if (bestCn > 0) {
        score += bestCn * 3.0 * wIdf;
        if (!isGen) {
          cnHits++;
          specificHits++;
        }
      }
      if (bestSingleAl > 0) {
        score += bestSingleAl * 2.5 * wIdf;
        if (!isGen) {
          specificHits++;
          if (bestSingleAl >= 0.85) strongAnchor = true;
        }
      } else if (bestAl > 0) {
        score += bestAl * 1.4 * wIdf;
        if (!isGen) specificHits++;
      }
      if (bestCt > 0) {
        score += bestCt * 1.6 * wIdf;
        if (!isGen) specificHits++;
      }

      // Concept group bridge (for conversational events or indirect phrasing)
      if (bestCn === 0 && bestAl === 0 && bestCt === 0 && !isGen) {
        const qC = WORD_TO_CONCEPTS.get(qt) ?? WORD_TO_CONCEPTS.get(stem(qt)) ?? [];
        if (qC.length > 0) {
          let conceptHit = false;
          for (const t of ctSet) {
            const tC = WORD_TO_CONCEPTS.get(t) ?? WORD_TO_CONCEPTS.get(stem(t)) ?? [];
            if (qC.some((c) => tC.includes(c))) {
              conceptHit = true;
              break;
            }
          }
          if (conceptHit) {
            score += 1.2;
            specificHits++;
          }
        }
      }
    }

    if (cnHits > 0) strongAnchor = true;
    return { score, strongAnchor, specificHits };
  }

  // First evaluate all in-domain events (both eligible and ineligible)
  const scores = new Map<string, MatchDetail>();
  const primaryIneligTokens = new Set<string>();
  let bestIneligDomainScore = 0;

  for (const it of indexed) {
    const det = scoreEvent(it);
    scores.set(it.ev.id, det);
    if (!it.eligible && it.inDomain) {
      // Check if this event's terminal successor is eligible; if so, it's NOT blocking!
      const term = terminalOf.get(it.ev.id);
      if (!term || !term.eligible) {
        if (det.score > bestIneligDomainScore) bestIneligDomainScore = det.score;
        if (det.strongAnchor) {
          for (const t of it.cnTokens) {
            if (!STOP.has(t) && !GENERIC.has(t)) primaryIneligTokens.add(t);
          }
        }
      }
    }
  }

  // Propagate scores from superseded events to their eligible terminal successor
  const eligibleScores = new Map<string, MatchDetail>();
  for (const it of indexed) {
    if (it.eligible) {
      eligibleScores.set(it.ev.id, { ...scores.get(it.ev.id)! });
    }
  }
  for (const it of indexed) {
    if (!it.eligible) {
      const term = terminalOf.get(it.ev.id);
      if (term && term.eligible) {
        const src = scores.get(it.ev.id)!;
        if (src.score > 0) {
          const cur = eligibleScores.get(term.ev.id)!;
          eligibleScores.set(term.ev.id, {
            score: Math.max(cur.score, src.score * 0.9),
            strongAnchor: cur.strongAnchor || src.strongAnchor,
            specificHits: Math.max(cur.specificHits, src.specificHits),
          });
        }
      }
    }
  }

  // Suppress incidental content-only hits when a token is the primary canonical anchor of an in-domain ineligible event
  const candidates: Array<{ id: string; score: number; strongAnchor: boolean; specificHits: number }> = [];
  for (const it of indexed) {
    if (!it.eligible) continue;
    const det = eligibleScores.get(it.ev.id)!;
    if (det.specificHits === 0 || det.score < 1.0) continue;

    // If this eligible event has NO strongAnchor of its own, check if an in-domain ineligible event clearly dominates
    if (!det.strongAnchor && bestIneligDomainScore > det.score * 1.35) {
      continue;
    }
    candidates.push({ id: it.ev.id, ...det });
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const sa = byId.get(a.id)!.sequence;
    const sb = byId.get(b.id)!.sequence;
    if (sa !== sb) return sa - sb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // Relation expansion: pull in eligible participants of top strong matches
  const selectedIds: string[] = [];
  const selectedSet = new Set<string>();
  const addId = (id: string) => {
    if (selectedSet.has(id) || selectedIds.length >= topK) return;
    selectedSet.add(id);
    selectedIds.push(id);
  };

  for (const c of candidates) {
    addId(c.id);
    const ev = byId.get(c.id)!;
    const parts = ev.attributes?.participants ?? [];
    for (const pid of parts) {
      const pIdx = idxById.get(pid);
      if (pIdx && pIdx.eligible) addId(pid);
    }
    // Also check reverse participants (relation events referencing this event)
    if (c.strongAnchor) {
      for (const other of indexed) {
        if (other.eligible && (other.ev.attributes?.participants ?? []).includes(c.id)) {
          addId(other.ev.id);
        }
      }
    }
  }

  return selectedIds;
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const files = readdirSync(INPUT_DIR).filter((f) => f.endsWith('.in'));
if (files.length === 0) {
  throw new Error(`No .in file found in ${INPUT_DIR}`);
}
mkdirSync(OUTPUT_DIR, { recursive: true });
for (const file of files) {
  const id = basename(file, '.in');
  const raw = readFileSync(join(INPUT_DIR, file), 'utf8');
  const input = JSON.parse(raw) as CaseInput;
  const result = solve(input);
  writeFileSync(join(OUTPUT_DIR, `${id}.out`), JSON.stringify(result), 'utf8');
}
