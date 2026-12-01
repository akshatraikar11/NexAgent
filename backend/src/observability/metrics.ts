/**
 * Minimal Prometheus text-exposition metrics registry (no external dependency).
 * Counters/gauges are in-process; the /metrics endpoint serializes them.
 * Format: https://prometheus.io/docs/instrumenting/exposition_formats/
 */

type Labels = Record<string, string | number>;

function escapeLabelValue(v: string | number): string {
  return String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

export function serializeLabels(labels?: Labels): string {
  if (!labels || Object.keys(labels).length === 0) return '';
  const parts = Object.entries(labels).map(([k, v]) => `${k}="${escapeLabelValue(v)}"`);
  return `{${parts.join(',')}}`;
}

export class MetricsRegistry {
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private help = new Map<string, string>();

  counter(name: string, labels?: Labels, by = 1, help?: string): void {
    const key = `${name}${serializeLabels(labels)}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + by);
    if (help && !this.help.has(name)) this.help.set(name, help);
  }

  gauge(name: string, value: number, labels?: Labels, help?: string): void {
    const key = `${name}${serializeLabels(labels)}`;
    this.gauges.set(key, value);
    if (help && !this.help.has(name)) this.help.set(name, help);
  }

  /** Renders the full exposition document. */
  render(): string {
    const lines: string[] = [];
    const emitted = new Set<string>();

    const emit = (entries: Map<string, number>, type: 'counter' | 'gauge') => {
      for (const [key, value] of entries) {
        const base = key.split('{')[0];
        if (!emitted.has(base)) {
          emitted.add(base);
          const h = this.help.get(base);
          if (h) lines.push(`# HELP ${base} ${h}`);
          lines.push(`# TYPE ${base} ${type}`);
        }
        lines.push(`${key} ${value}`);
      }
    };

    emit(this.counters, 'counter');
    emit(this.gauges, 'gauge');
    return lines.join('\n') + '\n';
  }
}

export const metrics = new MetricsRegistry();

/** Built-in process + queue gauges, refreshed on scrape. */
export async function collectRuntimeMetrics(
  getQueueStatus: () => { queueLength: number; dlqLength: number; activeWorkers: number },
  isDbConnected: () => Promise<boolean>
): Promise<void> {
  metrics.gauge('nexagent_process_uptime_seconds', process.uptime(), undefined, 'Process uptime in seconds');
  metrics.gauge('nexagent_process_memory_heap_bytes', process.memoryUsage().heapUsed, undefined, 'Heap used bytes');
  const qs = getQueueStatus();
  metrics.gauge('nexagent_queue_depth', qs.queueLength, undefined, 'Pending queue jobs');
  metrics.gauge('nexagent_dlq_depth', qs.dlqLength, undefined, 'Dead-letter queue jobs');
  metrics.gauge('nexagent_queue_active_workers', qs.activeWorkers, undefined, 'Active worker leases');
  metrics.gauge('nexagent_db_connected', (await isDbConnected()) ? 1 : 0, undefined, 'Database connectivity (1=up)');
}
