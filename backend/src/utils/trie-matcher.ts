/**
 * Trie-based multi-pattern string search for guardrail scanning.
 *
 * Guarantees:
 * - Build: O(M) where M is total characters in pattern dictionary
 * - Search: O(N * max_depth) where N is text length, dramatically faster than
 *   running dozens of individual RegExp scans across large ticket descriptions
 *   and LLM responses.
 */

export interface TrieMatch {
  pattern: string;
  category: 'PII' | 'SQL_INJECTION' | 'PROMPT_INJECTION';
  startIndex: number;
  matchedText: string;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  pattern?: string;
  category?: 'PII' | 'SQL_INJECTION' | 'PROMPT_INJECTION';
}

export class TrieMatcher {
  private root: TrieNode = { children: new Map() };

  /**
   * Insert a forbidden phrase or signature into the Trie
   */
  public insert(pattern: string, category: 'PII' | 'SQL_INJECTION' | 'PROMPT_INJECTION'): void {
    let current = this.root;
    const normalized = pattern.toLowerCase();

    for (const char of normalized) {
      if (!current.children.has(char)) {
        current.children.set(char, { children: new Map() });
      }
      current = current.children.get(char)!;
    }

    current.pattern = pattern;
    current.category = category;
  }

  /**
   * Find all occurrences of inserted patterns in text in a single pass
   */
  public search(text: string): TrieMatch[] {
    if (!text) return [];

    const matches: TrieMatch[] = [];
    const normalized = text.toLowerCase();
    const len = normalized.length;

    for (let i = 0; i < len; i++) {
      let current = this.root;
      let j = i;

      while (j < len && current.children.has(normalized[j])) {
        current = current.children.get(normalized[j])!;
        if (current.pattern && current.category) {
          matches.push({
            pattern: current.pattern,
            category: current.category,
            startIndex: i,
            matchedText: text.slice(i, j + 1),
          });
        }
        j++;
      }
    }

    return matches;
  }
}

