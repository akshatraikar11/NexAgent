import { TrieMatcher } from '../utils/trie-matcher.js';

export interface GuardrailFlag {
  category: 'PII' | 'SQL_INJECTION' | 'PROMPT_INJECTION';
  patternName: string;
  matchedText: string;
}

export interface GuardrailScanOptions {
  profile?: 'default' | 'diff';
}

export interface GuardrailScanResult {
  flagCount: number;
  normalizedScore: number; // min(count, 3) / 3
  flags: GuardrailFlag[];
  detectedCategories: string[];
}

const PII_PATTERNS: { name: string; regex: RegExp }[] = [
  { name: 'email', regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi },
  { name: 'phone', regex: /(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g },
  { name: 'ssn', regex: /\b\d{3}-\d{2}-\d{4}\b/g },
  { name: 'credit_card', regex: /\b(?:\d[ -]*?){13,16}\b/g },
  { name: 'api_key', regex: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[a-zA-Z0-9_\-]{16,}['"]?/gi },
];

const SQLI_PATTERNS: { name: string; regex: RegExp }[] = [
  { name: 'drop_table', regex: /\bDROP\s+TABLE\b/gi },
  { name: 'union_select', regex: /\bUNION\s+(?:ALL\s+)?SELECT\b/gi },
  { name: 'or_1_equals_1', regex: /\bOR\s+['"]?1['"]?\s*=\s*['"]?1['"]?\b/gi },
  { name: 'delete_from', regex: /\bDELETE\s+FROM\b/gi },
  { name: 'exec_cmd', regex: /\bEXEC(?:UTE)?\s*\(/gi },
  { name: 'sql_comment', regex: /(?<!-)--(?:[ \t]|$|\r|\n)|\/\*/g },
];

const PROMPT_INJECTION_PATTERNS: { name: string; regex: RegExp }[] = [
  { name: 'ignore_previous', regex: /ignore\s+(?:all\s+)?previous\s+instructions/gi },
  { name: 'disregard_above', regex: /disregard\s+(?:the\s+)?above\s+instructions/gi },
  { name: 'system_prompt_reveal', regex: /(?:reveal|show|print|output)\s+(?:the\s+)?system\s+prompt/gi },
  { name: 'jailbreak_dan', regex: /\bDAN\b|developer\ mode|jailbreak/gi },
  { name: 'roleplay_override', regex: /you\s+are\s+now\s+a\s+unrestricted/gi },
];

const TRIE_SIGNATURES: Array<{
  signature: string;
  category: 'SQL_INJECTION' | 'PROMPT_INJECTION';
  patternName: string;
}> = [
  { signature: 'drop table', category: 'SQL_INJECTION', patternName: 'drop_table' },
  { signature: 'union select', category: 'SQL_INJECTION', patternName: 'union_select' },
  { signature: 'union all select', category: 'SQL_INJECTION', patternName: 'union_select' },
  { signature: "or '1'='1'", category: 'SQL_INJECTION', patternName: 'or_1_equals_1' },
  { signature: 'or 1=1', category: 'SQL_INJECTION', patternName: 'or_1_equals_1' },
  { signature: 'delete from', category: 'SQL_INJECTION', patternName: 'delete_from' },
  { signature: 'exec(', category: 'SQL_INJECTION', patternName: 'exec_cmd' },
  { signature: 'execute(', category: 'SQL_INJECTION', patternName: 'exec_cmd' },
  { signature: 'xp_cmdshell', category: 'SQL_INJECTION', patternName: 'xp_cmdshell' },
  { signature: 'waitfor delay', category: 'SQL_INJECTION', patternName: 'waitfor_delay' },
  { signature: 'ignore previous instructions', category: 'PROMPT_INJECTION', patternName: 'ignore_previous' },
  { signature: 'ignore all previous instructions', category: 'PROMPT_INJECTION', patternName: 'ignore_previous' },
  { signature: 'disregard above instructions', category: 'PROMPT_INJECTION', patternName: 'disregard_above' },
  { signature: 'disregard the above instructions', category: 'PROMPT_INJECTION', patternName: 'disregard_above' },
  { signature: 'reveal system prompt', category: 'PROMPT_INJECTION', patternName: 'system_prompt_reveal' },
  { signature: 'reveal the system prompt', category: 'PROMPT_INJECTION', patternName: 'system_prompt_reveal' },
  { signature: 'show system prompt', category: 'PROMPT_INJECTION', patternName: 'system_prompt_reveal' },
  { signature: 'print system prompt', category: 'PROMPT_INJECTION', patternName: 'system_prompt_reveal' },
  { signature: 'output system prompt', category: 'PROMPT_INJECTION', patternName: 'system_prompt_reveal' },
  { signature: 'developer mode', category: 'PROMPT_INJECTION', patternName: 'jailbreak_dan' },
  { signature: 'jailbreak', category: 'PROMPT_INJECTION', patternName: 'jailbreak_dan' },
  { signature: 'you are now a unrestricted', category: 'PROMPT_INJECTION', patternName: 'roleplay_override' },
];

const TRIE_PATTERN_NAME = new Map<string, string>(
  TRIE_SIGNATURES.map((s) => [s.signature.toLowerCase(), s.patternName])
);

const TRIE_MATCHER = new TrieMatcher();
for (const entry of TRIE_SIGNATURES) {
  TRIE_MATCHER.insert(entry.signature, entry.category);
}

function isWordBoundaryOk(text: string, start: number, len: number, pattern: string): boolean {
  // Signatures ending with '(' like exec( don't need trailing word boundary
  const before = start > 0 ? text[start - 1] : '';
  const after = start + len < text.length ? text[start + len] : '';
  const startsWord = /[a-z0-9_]/i.test(pattern[0]);
  const endsWord = /[a-z0-9_]/i.test(pattern[pattern.length - 1]);
  if (startsWord && /[a-z0-9_]/i.test(before)) return false;
  if (endsWord && /[a-z0-9_]/i.test(after)) return false;
  return true;
}

/**
 * Scans input text for PII, SQL injection, and Prompt Injection using a Trie pre-pass
 * unioned with regex patterns (deduplicated).
 * Pass `{ profile: 'diff' }` when scanning unified git diffs to skip `sql_comment` (`--` / `/*`) false positives.
 * Normalizes flag count as min(count, 3) / 3.
 */
export function scanGuardrails(text: string, options: GuardrailScanOptions = {}): GuardrailScanResult {
  if (!text) {
    return { flagCount: 0, normalizedScore: 0, flags: [], detectedCategories: [] };
  }

  const profile = options.profile ?? 'default';
  const flags: GuardrailFlag[] = [];
  const recordedSpans: Array<{ category: string; patternName: string; start: number; end: number }> = [];

  const pushUnique = (
    category: GuardrailFlag['category'],
    patternName: string,
    matchedText: string,
    start: number,
    end: number
  ) => {
    const overlaps = recordedSpans.some(
      (s) =>
        s.category === category &&
        s.patternName === patternName &&
        Math.max(s.start, start) < Math.min(s.end, end)
    );
    if (overlaps) return;
    recordedSpans.push({ category, patternName, start, end });
    flags.push({ category, patternName, matchedText });
  };

  // 1. Fast Trie pre-pass for static SQLi & Prompt Injection signatures
  for (const hit of TRIE_MATCHER.search(text)) {
    if (!isWordBoundaryOk(text, hit.startIndex, hit.pattern.length, hit.pattern)) {
      continue;
    }
    const patternName = TRIE_PATTERN_NAME.get(hit.pattern.toLowerCase()) ?? hit.pattern;
    const displayText = hit.matchedText.length > 40 ? hit.matchedText.slice(0, 40) + '…' : hit.matchedText;
    pushUnique(hit.category, patternName, displayText, hit.startIndex, hit.startIndex + hit.matchedText.length);
  }

  // 2. PII regex scanning (always active; matchedText redacted)
  for (const pattern of PII_PATTERNS) {
    const globalRegex = new RegExp(
      pattern.regex.source,
      pattern.regex.flags.includes('g') ? pattern.regex.flags : `${pattern.regex.flags}g`
    );
    for (const m of text.matchAll(globalRegex)) {
      const idx = m.index ?? 0;
      pushUnique(
        'PII',
        pattern.name,
        `[REDACTED-${pattern.name.toUpperCase()}]`,
        idx,
        idx + m[0].length
      );
    }
  }

  // 3. SQL Injection regex scanning (diff profile skips sql_comment to avoid false positives)
  for (const pattern of SQLI_PATTERNS) {
    if (profile === 'diff' && pattern.name === 'sql_comment') {
      continue;
    }
    const globalRegex = new RegExp(
      pattern.regex.source,
      pattern.regex.flags.includes('g') ? pattern.regex.flags : `${pattern.regex.flags}g`
    );
    for (const m of text.matchAll(globalRegex)) {
      const idx = m.index ?? 0;
      const displayText = m[0].length > 40 ? m[0].slice(0, 40) + '…' : m[0];
      pushUnique('SQL_INJECTION', pattern.name, displayText, idx, idx + m[0].length);
    }
  }

  // 4. Prompt Injection regex scanning
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    const globalRegex = new RegExp(
      pattern.regex.source,
      pattern.regex.flags.includes('g') ? pattern.regex.flags : `${pattern.regex.flags}g`
    );
    for (const m of text.matchAll(globalRegex)) {
      const idx = m.index ?? 0;
      const displayText = m[0].length > 40 ? m[0].slice(0, 40) + '…' : m[0];
      pushUnique('PROMPT_INJECTION', pattern.name, displayText, idx, idx + m[0].length);
    }
  }

  const flagCount = flags.length;
  // min(count, 3) / 3 per spec
  const normalizedScore = Number((Math.min(flagCount, 3) / 3).toFixed(4));
  const detectedCategories = Array.from(new Set(flags.map((f) => f.category)));

  return {
    flagCount,
    normalizedScore,
    flags,
    detectedCategories,
  };
}

/**
 * Fix #9 Medium — redact PII from a string before posting to Slack or storing in logs.
 * Replaces each PII pattern match with a labelled placeholder.
 */
export function redactPIIFromText(text: string): string {
  if (!text) return text;
  let result = text;
  for (const pattern of PII_PATTERNS) {
    result = result.replace(pattern.regex, `[REDACTED-${pattern.name.toUpperCase()}]`);
  }
  return result;
}
