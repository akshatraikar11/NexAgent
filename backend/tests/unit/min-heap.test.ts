import { describe, it, expect } from 'vitest';
import { MinHeap } from '../../src/utils/min-heap.js';

describe('DSA: Binary Min-Heap Priority Queue', () => {
  it('correctly maintains min-heap property on numbers', () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    const nums = [42, 10, 8, 100, 3, 25, 1];
    for (const n of nums) {
      heap.push(n);
    }

    expect(heap.size()).toBe(7);
    expect(heap.peek()).toBe(1);

    const sorted: number[] = [];
    while (!heap.isEmpty()) {
      sorted.push(heap.pop()!);
    }

    expect(sorted).toEqual([1, 3, 8, 10, 25, 42, 100]);
    expect(heap.isEmpty()).toBe(true);
  });

  it('handles custom comparator for object priorities', () => {
    interface Task {
      name: string;
      priority: number;
    }

    const heap = new MinHeap<Task>((a, b) => a.priority - b.priority);
    heap.push({ name: 'low', priority: 4 });
    heap.push({ name: 'emergency', priority: 1 });
    heap.push({ name: 'normal', priority: 3 });
    heap.push({ name: 'high', priority: 2 });

    expect(heap.pop()?.name).toBe('emergency');
    expect(heap.pop()?.name).toBe('high');
    expect(heap.pop()?.name).toBe('normal');
    expect(heap.pop()?.name).toBe('low');
    expect(heap.pop()).toBeUndefined();
  });

  it('returns sorted array without modifying original heap via toSortedArray', () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    heap.push(5);
    heap.push(2);
    heap.push(8);

    const sorted = heap.toSortedArray();
    expect(sorted).toEqual([2, 5, 8]);
    expect(heap.size()).toBe(3);
    expect(heap.peek()).toBe(2);
  });
});

