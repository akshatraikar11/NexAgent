import { describe, it, expect, beforeEach } from 'vitest';
import { DisjointSetUnion, AlertInvertedIndex } from '../../src/utils/alert-indexer.js';

describe('DSA: Alert Correlation Data Structures (Inverted Index & DSU)', () => {
  describe('DisjointSetUnion (Union-Find)', () => {
    let dsu: DisjointSetUnion;

    beforeEach(() => {
      dsu = new DisjointSetUnion();
    });

    it('creates disjoint sets and finds their canonical representatives', () => {
      expect(dsu.find('A')).toBe('A');
      expect(dsu.find('B')).toBe('B');
      expect(dsu.connected('A', 'B')).toBe(false);
    });

    it('correctly unions elements and performs path compression', () => {
      dsu.union('A', 'B');
      dsu.union('B', 'C');

      expect(dsu.connected('A', 'C')).toBe(true);
      expect(dsu.connected('A', 'B')).toBe(true);

      dsu.union('D', 'E');
      expect(dsu.connected('A', 'D')).toBe(false);

      // Transitive union
      dsu.union('C', 'E');
      expect(dsu.connected('A', 'D')).toBe(true);
    });

    it('clusters grouped items correctly', () => {
      dsu.union('alert-1', 'alert-2');
      dsu.union('alert-3', 'alert-4');
      dsu.union('alert-2', 'alert-5');

      const clusters = dsu.getClusters();
      // Total 2 distinct clusters
      expect(clusters.size).toBe(2);

      const root1 = dsu.find('alert-1');
      const root2 = dsu.find('alert-3');
      expect(clusters.get(root1)?.sort()).toEqual(['alert-1', 'alert-2', 'alert-5']);
      expect(clusters.get(root2)?.sort()).toEqual(['alert-3', 'alert-4']);
    });
  });

  describe('AlertInvertedIndex', () => {
    let index: AlertInvertedIndex;

    beforeEach(() => {
      index = new AlertInvertedIndex();
    });

    it('indexes groups by keywords and finds candidate groups', () => {
      index.indexGroup('group-postgres', ['postgres', 'connection', 'timeout', 'database']);
      index.indexGroup('group-redis', ['redis', 'connection', 'cache', 'timeout']);
      index.indexGroup('group-frontend', ['react', 'nextjs', 'render', 'hydrate']);

      // An alert with "postgres timeout" should match group-postgres first
      const candidates = index.findCandidateGroupIds(['postgres', 'timeout']);
      expect(candidates[0]).toBe('group-postgres');
      expect(candidates).toContain('group-redis');
      expect(candidates).not.toContain('group-frontend');
    });

    it('cleans up removed groups properly', () => {
      index.indexGroup('group-1', ['memory', 'leak']);
      expect(index.findCandidateGroupIds(['memory'])).toContain('group-1');

      index.removeGroup('group-1');
      expect(index.findCandidateGroupIds(['memory'])).toEqual([]);
    });
  });
});

