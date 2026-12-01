// Lightweight offline memory retrieval system for memeval (Node 22, stdlib only).
const fs = process.getBuiltinModule('node:fs');

const STOP = new Set(
  'a an the is are was were be been being have has had do does did will would could should may might must shall can to of in on at by for with from as into through about above below between under over against during before after without within along following across behind beyond plus except but up down out off around near and or not no nor so yet both either neither than too very just what which who whom whose when where why how all any each few more most other some such this that these those i me my we our you your he him his she her it its they them their ok okay well basically honestly really actually like ugh tell give want need think thinking know also even still only much many here there then now way make made get got go going see say said let put set take keep try trying mean seems something anything everything nothing someone anyone please thanks'.split(' ')
);

const GENERIC = new Set(
  'use used using uses pattern patterns setup config configure configured configuration strategy approach handle handling handles structure structured layer system systems service services project work working style mode open new good best right overview summarize summary list option options menu recommendation recommend suggest explain question questions decision decisions preference preferences tool tools stack migration migrate rule rules data code codebase user story instead rather replace replaced next current currently these days backstory sprint unresolved evaluate evaluating report across given catch catches chain rather based write writes wrote written'.split(' ')
);

const CONCEPTS = [
  'live lives living reside resides residing city town hometown residence moved move relocate relocated settled',
  'job occupation profession career employer company hired role',
  'hobby hobbies pastime leisure',
  'pet pets dog cat puppy kitten',
  'birthday born birth age',
  'allergy allergic allergies diet dietary',
  'trip vacation travel flight flew fly visited',
  'depend depends dependency dependencies require requires',
  'fail fails failure failing error errors exception exceptions',
  'deploy deploys deployment deployments release rollout rolling',
  'test tests testing spec specs unit',
  'lint linting linter formatter formatting',
  'auth authentication authorize authorization login session',
  'db database databases storage store',
];

const WORD_CONCEPT = new Map();
for (let i = 0; i < CONCEPTS.length; i++) {
  for (const w of CONCEPTS[i].split(' ')) {
    let list = WORD_CONCEPT.get(w);
    if (!list) WORD_CONCEPT.set(w, (list = []));
    list.push(i);
  }
}

function stem(w) {
  const n = w.length;
  if (n <= 4) return w;
  if (n > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (n > 6 && w.endsWith('ing')) return w.slice(0, -3);
  if (n > 5 && w.endsWith('ed')) return w.slice(0, -2);
  if (n > 5 && (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes') || w.endsWith('sses'))) {
    return w.slice(0, -2);
  }
  if (!w.endsWith('ss') && w.endsWith('s')) return w.slice(0, -1);
  return w;
}

function tokenize(s) {
  if (!s) return [];
  const m = s.toLowerCase().match(/[a-z0-9]+/g);
  return m ?? [];
}

function squash(w) {
  return w.replace(/(.)\1+/g, '$1');
}

function eqFrom(a, ia, b, ib) {
  const rem = a.length - ia;
  if (rem !== b.length - ib) return false;
  for (let k = 0; k < rem; k++) {
    if (a.charCodeAt(ia + k) !== b.charCodeAt(ib + k)) return false;
  }
  return true;
}

// Allocation-free Damerau-Levenshtein <= 1 check
function dlLeq1(a, b) {
  const la = a.length;
  const lb = b.length;
  const diff = la - lb;
  if (diff > 1 || diff < -1) return false;
  const minL = la < lb ? la : lb;
  let i = 0;
  while (i < minL && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === minL) return true;
  if (diff === 0) {
    if (eqFrom(a, i + 1, b, i + 1)) return true;
    return i + 1 < la && a.charCodeAt(i) === b.charCodeAt(i + 1) && a.charCodeAt(i + 1) === b.charCodeAt(i) && eqFrom(a, i + 2, b, i + 2);
  }
  return diff === 1 ? eqFrom(a, i + 1, b, i) : eqFrom(a, i, b, i + 1);
}

function fuzzyMatch(q, qs, qsq, qDigit, t) {
  if (q === t) return 1.0;
  const ts = stem(t);
  if (qs === ts && qs.length >= 3) return 0.95;
  if (qDigit || /\d/.test(t)) return 0;
  const ql = q.length;
  const tl = t.length;
  if (ql >= 4 && tl >= 4 && q.charCodeAt(0) === t.charCodeAt(0) && q.charCodeAt(ql - 1) === t.charCodeAt(tl - 1)) {
    if (qsq === squash(t)) return 0.88;
  }
  if ((ql >= 6 || tl >= 6) && q.charCodeAt(0) === t.charCodeAt(0) && dlLeq1(q, t)) return 0.85;
  return 0;
}

function isInDomain(attrs, reqScope) {
  const sc = attrs.scope;
  if (!sc || sc.length === 0) return true;
  if (sc.includes('user:universal')) return false;
  if (reqScope.length === 0) return true;
  for (let i = 0; i < sc.length; i++) {
    if (reqScope.includes(sc[i])) return true;
  }
  return false;
}

function isEligible(ev, reqScope) {
  const a = ev.attributes;
  if (!a) return true;
  const es = a.epistemic_status;
  if (es === 'superseded' || es === 'archived' || es === 'retracted' || es === 'invalidated') return false;
  if (a.superseded_by || a.resolved_at || a.type === 'open_question' || a.pinned === true) return false;
  return isInDomain(a, reqScope);
}

function solve(input) {
  const req = input.request;
  const query = (req.query ?? '').trim();
  if (!query) return [];

  const allEvents = input.events;
  const userEvents = [];
  for (let i = 0; i < allEvents.length; i++) {
    if (allEvents[i].owner === req.user) userEvents.push(allEvents[i]);
  }
  if (userEvents.length === 0) return [];

  const reqScope = req.scope ?? [];
  const topK = req.budget?.top_k ?? 10;

  if (typeof req.budget?.maxBeliefs === 'number') {
    let pinnedActive = 0;
    for (let i = 0; i < userEvents.length; i++) {
      const a = userEvents[i].attributes;
      if (!a || a.pinned !== true) continue;
      if (a.epistemic_status === 'superseded' || a.epistemic_status === 'archived') continue;
      if (a.superseded_by || a.resolved_at || a.type === 'open_question') continue;
      const sc = a.scope;
      if (!sc || sc.length === 0 || sc.includes('user:universal') || reqScope.length === 0 || sc.some((s) => reqScope.includes(s))) {
        pinnedActive++;
      }
    }
    if (req.budget.maxBeliefs <= pinnedActive) return [];
  }

  const rawQ = tokenize(query);
  const qToks = [];
  const qSeen = new Set();
  for (let i = 0; i < rawQ.length; i++) {
    const t = rawQ[i];
    if (t.length > 1 && !STOP.has(t) && !qSeen.has(t)) {
      qSeen.add(t);
      qToks.push(t);
    }
  }
  if (qToks.length === 0) return [];

  const qMeta = qToks.map((q) => {
    const qs = stem(q);
    return {
      q,
      qs,
      qsq: squash(q),
      hasDigit: /\d/.test(q),
      isGen: GENERIC.has(q),
      concepts: WORD_CONCEPT.get(q) ?? WORD_CONCEPT.get(qs) ?? null,
    };
  });

  const paddedQuery = ' ' + query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';

  const nEvents = userEvents.length;
  const byId = new Map();
  const idxById = new Map();
  const df = new Map();
  const indexed = new Array(nEvents);

  for (let i = 0; i < nEvents; i++) {
    const ev = userEvents[i];
    byId.set(ev.id, ev);
    const a = ev.attributes ?? {};
    const cn = tokenize((a.canonical_name ?? '').replace(/_/g, ' ')).filter((t) => !STOP.has(t));
    const aliasPhrases = [];
    const al = [];
    const singleAl = [];
    if (a.aliases) {
      for (let j = 0; j < a.aliases.length; j++) {
        const norm = a.aliases[j].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        if (norm.length >= 2) aliasPhrases.push(norm);
        const toks = norm ? norm.split(' ').filter((t) => !STOP.has(t)) : [];
        if (toks.length === 1) singleAl.push(toks[0]);
        for (let k = 0; k < toks.length; k++) al.push(toks[k]);
      }
    }
    const ct = tokenize(ev.content).filter((t) => !STOP.has(t));

    const uniq = new Set([...cn, ...al, ...ct]);
    for (const t of uniq) df.set(t, (df.get(t) ?? 0) + 1);

    const item = {
      ev,
      eligible: isEligible(ev, reqScope),
      inDomain: isInDomain(a, reqScope),
      cn: Array.from(new Set(cn)),
      aliasPhrases,
      al: Array.from(new Set(al)),
      singleAl: Array.from(new Set(singleAl)),
      ct: Array.from(new Set(ct)),
      hasParts: !!(a.participants && a.participants.length > 0),
    };
    indexed[i] = item;
    idxById.set(ev.id, item);
  }

  const terminalOf = new Map();
  for (let i = 0; i < nEvents; i++) {
    const it = indexed[i];
    const a = it.ev.attributes;
    if (a && (a.epistemic_status === 'superseded' || a.superseded_by)) {
      let cur = it.ev;
      const seen = new Set();
      while (cur && cur.attributes?.superseded_by && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = byId.get(cur.attributes.superseded_by);
      }
      terminalOf.set(it.ev.id, cur && cur.id !== it.ev.id ? idxById.get(cur.id) ?? null : null);
    }
  }

  const qIdf = qMeta.map((m) => {
    if (m.isGen) return 0.25;
    const d = df.get(m.q) ?? 0;
    return Math.log(1 + (nEvents - d + 0.5) / (d + 0.5)) + 0.5;
  });

  function scoreItem(it) {
    let score = 0;
    let strongAnchor = false;
    let specificHits = 0;

    for (let i = 0; i < it.aliasPhrases.length; i++) {
      const ph = it.aliasPhrases[i];
      if (paddedQuery.includes(' ' + ph + ' ')) {
        const hasSpec = ph.split(' ').some((t) => !STOP.has(t) && !GENERIC.has(t));
        score += hasSpec ? 4.5 : 1.5;
        if (hasSpec) {
          strongAnchor = true;
          specificHits++;
        }
      }
    }

    let cnHits = 0;
    for (let i = 0; i < qMeta.length; i++) {
      const { q, qs, qsq, hasDigit, isGen, concepts } = qMeta[i];
      const wIdf = qIdf[i];
      let bestCn = 0;
      let bestAl = 0;
      let bestSingleAl = 0;
      let bestCt = 0;

      for (let j = 0; j < it.cn.length; j++) {
        const s = fuzzyMatch(q, qs, qsq, hasDigit, it.cn[j]);
        if (s > bestCn) bestCn = s;
      }
      for (let j = 0; j < it.al.length; j++) {
        const s = fuzzyMatch(q, qs, qsq, hasDigit, it.al[j]);
        if (s > bestAl) bestAl = s;
      }
      for (let j = 0; j < it.singleAl.length; j++) {
        const s = fuzzyMatch(q, qs, qsq, hasDigit, it.singleAl[j]);
        if (s > bestSingleAl) bestSingleAl = s;
      }
      for (let j = 0; j < it.ct.length; j++) {
        const s = fuzzyMatch(q, qs, qsq, hasDigit, it.ct[j]);
        if (s > bestCt) bestCt = s;
      }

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

      if (bestCn === 0 && bestAl === 0 && bestCt === 0 && !isGen && concepts) {
        let hit = false;
        for (let j = 0; j < it.ct.length && !hit; j++) {
          const t = it.ct[j];
          const tc = WORD_CONCEPT.get(t) ?? WORD_CONCEPT.get(stem(t));
          if (tc) {
            for (let k = 0; k < concepts.length; k++) {
              if (tc.includes(concepts[k])) {
                hit = true;
                break;
              }
            }
          }
        }
        if (hit) {
          score += 1.2;
          specificHits++;
        }
      }
    }

    if (cnHits > 0) strongAnchor = true;
    return { score, strongAnchor, specificHits };
  }

  const scores = new Map();
  let bestIneligDomainScore = 0;

  for (let i = 0; i < nEvents; i++) {
    const it = indexed[i];
    const det = scoreItem(it);
    scores.set(it.ev.id, det);
    if (!it.eligible && it.inDomain) {
      const term = terminalOf.get(it.ev.id);
      if (!term || !term.eligible) {
        if (det.score > bestIneligDomainScore) bestIneligDomainScore = det.score;
      }
    }
  }

  const eligScores = new Map();
  for (let i = 0; i < nEvents; i++) {
    const it = indexed[i];
    if (it.eligible) eligScores.set(it.ev.id, { ...scores.get(it.ev.id) });
  }
  for (let i = 0; i < nEvents; i++) {
    const it = indexed[i];
    if (!it.eligible) {
      const term = terminalOf.get(it.ev.id);
      if (term && term.eligible) {
        const src = scores.get(it.ev.id);
        if (src.score > 0) {
          const cur = eligScores.get(term.ev.id);
          eligScores.set(term.ev.id, {
            score: Math.max(cur.score, src.score * 0.9),
            strongAnchor: cur.strongAnchor || src.strongAnchor,
            specificHits: Math.max(cur.specificHits, src.specificHits),
          });
        }
      }
    }
  }

  const candidates = [];
  for (let i = 0; i < nEvents; i++) {
    const it = indexed[i];
    if (!it.eligible) continue;
    const det = eligScores.get(it.ev.id);
    if (det.specificHits === 0 || det.score < 1.0) continue;
    if (!det.strongAnchor && bestIneligDomainScore > det.score * 1.35) continue;
    candidates.push({ id: it.ev.id, seq: it.ev.sequence, score: det.score, strongAnchor: det.strongAnchor });
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.seq !== b.seq ? a.seq - b.seq : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const relEvents = indexed.filter((x) => x.eligible && x.hasParts);
  const selected = [];
  const seenOut = new Set();
  const addId = (id) => {
    if (seenOut.has(id) || selected.length >= topK) return;
    seenOut.add(id);
    selected.push(id);
  };

  for (let i = 0; i < candidates.length && selected.length < topK; i++) {
    const c = candidates[i];
    addId(c.id);
    const parts = byId.get(c.id).attributes?.participants;
    if (parts) {
      for (let j = 0; j < parts.length; j++) {
        const p = idxById.get(parts[j]);
        if (p && p.eligible) addId(parts[j]);
      }
    }
    if (c.strongAnchor && relEvents.length > 0) {
      for (let j = 0; j < relEvents.length; j++) {
        if (relEvents[j].ev.attributes.participants.includes(c.id)) addId(relEvents[j].ev.id);
      }
    }
  }
  return selected;
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const files = fs.readdirSync(INPUT_DIR);
for (let i = 0; i < files.length; i++) {
  const f = files[i];
  if (!f.endsWith('.in')) continue;
  const input = JSON.parse(fs.readFileSync(INPUT_DIR + '/' + f, 'utf8'));
  const out = JSON.stringify(solve(input));
  const outPath = OUTPUT_DIR + '/' + f.slice(0, -3) + '.out';
  try {
    fs.writeFileSync(outPath, out, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      fs.writeFileSync(outPath, out, 'utf8');
    } else throw e;
  }
}
