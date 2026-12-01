import { EventEmitter } from 'events';

export const agentTaskEvents = new EventEmitter();
agentTaskEvents.setMaxListeners(100);

export function notifyAgentTaskUpdate(taskId: string): void {
  agentTaskEvents.emit(`task:${taskId}`);
}
