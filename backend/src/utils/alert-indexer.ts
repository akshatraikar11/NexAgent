/**
 * DisjointSetUnion (Union-Find) with Path Compression and Union by Rank.
 *
 * Used for dynamic connected components clustering of cascading infrastructure
 * alerts across distributed services in near O(α(N)) time.
 */
export class DisjointSetUnion {
  private parent = new Map<string, string>();
  private rank = new Map<string, number>();

  public find(x: string): string {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
      this.rank.set(x, 0);
    }
    const p = this.parent.get(x)!;
    if (p !== x) {
      const root = this.find(p);
      this.parent.set(x, root); // Path compression
      return root;
    }
    return x;
  }

  public union(x: string, y: string): string {
    const rootX = this.find(x);
    const rootY = this.find(y);

    if (rootX === rootY) return rootX;

    const rankX = this.rank.get(rootX) ?? 0;
    const rankY = this.rank.get(rootY) ?? 0;

    if (rankX < rankY) {
      this.parent.set(rootX, rootY);
      return rootY;
    } else if (rankX > rankY) {
      this.parent.set(rootY, rootX);
      return rootX;
    } else {
      this.parent.set(rootY, rootX);
      this.rank.set(rootX, rankX + 1);
      return rootX;
    }
  }

  public connected(x: string, y: string): boolean {
    return this.find(x) === this.find(y);
  }

  public getClusters(): Map<string, string[]> {
    const clusters = new Map<string, string[]>();
    for (const item of this.parent.keys()) {
      const root = this.find(item);
      if (!clusters.has(root)) {
        clusters.set(root, []);
      }
      clusters.get(root)!.push(item);
    }
    return clusters;
  }

  public clear(): void {
    this.parent.clear();
    this.rank.clear();
  }
}

/**
 * Inverted Index for fast sub-linear alert correlation.
 *
 * Maps extracted keyword tokens -> Set of AlertGroup IDs.
 * Instead of computing Jaccard similarity against all N open groups (O(N)),
 * we only score candidate groups that share at least 1 keyword token (O(k) where k << N).
 */
export class AlertInvertedIndex {
  private tokenToGroups = new Map<string, Set<string>>();
  private groupToTokens = new Map<string, Set<string>>();

  public indexGroup(groupId: string, tokens: string[]): void {
    if (!this.groupToTokens.has(groupId)) {
      this.groupToTokens.set(groupId, new Set());
    }
    const groupTokens = this.groupToTokens.get(groupId)!;

    for (const token of tokens) {
      const lower = token.toLowerCase();
      groupTokens.add(lower);

      if (!this.tokenToGroups.has(lower)) {
        this.tokenToGroups.set(lower, new Set());
      }
      this.tokenToGroups.get(lower)!.add(groupId);
    }
  }

  public findCandidateGroupIds(tokens: string[]): string[] {
    const candidateCounts = new Map<string, number>();

    for (const token of tokens) {
      const lower = token.toLowerCase();
      const matchingGroups = this.tokenToGroups.get(lower);
      if (matchingGroups) {
        for (const groupId of matchingGroups) {
          candidateCounts.set(groupId, (candidateCounts.get(groupId) || 0) + 1);
        }
      }
    }

    // Return candidate group IDs sorted by number of shared tokens descending
    return Array.from(candidateCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([groupId]) => groupId);
  }

  public removeGroup(groupId: string): void {
    const tokens = this.groupToTokens.get(groupId);
    if (tokens) {
      for (const token of tokens) {
        const groupSet = this.tokenToGroups.get(token);
        if (groupSet) {
          groupSet.delete(groupId);
          if (groupSet.size === 0) {
            this.tokenToGroups.delete(token);
          }
        }
      }
      this.groupToTokens.delete(groupId);
    }
  }

  public clear(): void {
    this.tokenToGroups.clear();
    this.groupToTokens.clear();
  }
}

export const alertInvertedIndex = new AlertInvertedIndex();
export const alertDSU = new DisjointSetUnion();

