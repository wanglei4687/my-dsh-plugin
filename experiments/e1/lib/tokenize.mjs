// Bilingual tokenization for the deterministic lexical baseline.
// English is split into lowercase alphanumeric tokens with a small stopword
// list. Chinese has no whitespace word boundaries, so contiguous CJK spans are
// turned into character bigrams (plus retained single characters for very
// short spans), which is a standard, dependency-free approach for CJK text.

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'is',
  'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'what', 'which',
  'who', 'how', 'why', 'when', 'where', 'this', 'that', 'these', 'those',
  'it', 'its', 'i', 'you', 'we', 'they', 'my', 'your', 'our', 'their',
  'should', 'would', 'could', 'can', 'will', 'shall', 'must', 'have', 'has',
  'had', 'not', 'no', 'with', 'about', 'at', 'by', 'from', 'use', 'using',
]);

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function isCjk(ch) {
  return CJK_RE.test(ch);
}

// Minimal deterministic English stemmer for the exact vocabulary used by the
// synthetic fixture. It is not a general-purpose stemmer; it exists only so
// that "fail"/"failed", "crash"/"crashed", "exit"/"exited" compare equal.
const STEM_EXACT = new Map([
  ['failed', 'fail'], ['crashed', 'crash'], ['exited', 'exit'],
  ['stopped', 'stop'], ['happened', 'happen'], ['timed', 'time'],
  ['changed', 'change'], ['caused', 'cause'], ['partitioned', 'partition'],
  ['isolated', 'isolate'], ['unreachable', 'unreachable'],
]);

function stem(t) {
  if (STEM_EXACT.has(t)) return STEM_EXACT.get(t);
  if (t.length <= 4) return t;
  if (t.endsWith('ing')) return t.slice(0, -3);
  if (t.endsWith('ed')) return t.slice(0, -2);
  if (t.endsWith('ly')) return t.slice(0, -2);
  if (t.endsWith('es')) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

export function tokenize(text, lang) {
  if (typeof text !== 'string' || text.length === 0) return [];
  if (lang === 'zh') {
    // Split the string into CJK and non-CJK runs; only CJK runs produce
    // bigrams. Non-CJK runs are tokenized like English.
    const tokens = [];
    let cjk = '';
    let other = '';
    const flushCjk = () => {
      if (cjk.length === 1) tokens.push(cjk);
      else for (let i = 0; i + 1 < cjk.length + 1 && i < cjk.length; i++) {
        if (i + 1 < cjk.length) tokens.push(cjk.slice(i, i + 2));
        else if (cjk.length === 1) tokens.push(cjk);
      }
      if (cjk.length > 1) tokens.push(cjk[cjk.length - 1]);
      cjk = '';
    };
    const flushOther = () => {
      if (other.trim()) {
        for (const t of tokenize(other, 'en')) tokens.push(t);
      }
      other = '';
    };
    for (const ch of text) {
      if (isCjk(ch)) {
        flushOther();
        cjk += ch;
      } else {
        flushCjk();
        other += ch;
      }
    }
    flushCjk();
    flushOther();
    return dedupe(tokens);
  }
  // English / generic path.
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u3400-\u9fff]+/)
    .filter(Boolean)
    .filter((t) => !STOPWORDS.has(t))
    .map(stem);
  return dedupe(tokens);
}

function dedupe(tokens) {
  return [...new Set(tokens)];
}

// Shared-token count between two token arrays.
export function sharedTokens(a, b) {
  const set = new Set(a);
  let n = 0;
  for (const t of b) if (set.has(t)) n++;
  return n;
}

// Normalize an entity key: lowercase + Unicode NFC.
export function normalizeEntity(key) {
  return key.normalize('NFC').trim().toLowerCase();
}
