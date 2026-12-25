export type Action = 'start' | 'stop' | 'switch'
import type { TargetConfig } from './schema.mjs'
export type { TargetConfig } from './schema.mjs'
export type Operation = { action: Action; model: string | null; operationId: string; ticket?: string }
export type TargetReply = { status: number; code: string; state?: unknown; expires?: number; ticket?: string }
export type ControlState = { phase: 'running' | 'stopped'; model: string; active: number; queued: number; at: number;
  healthy: boolean; accepting: boolean; coverage: boolean;
  workloads?: {source: 'muse-bridge' | 'muse-native'; active: number; queued: number; loading?: number}[] }
export type Permission = { code: string; actions?: Action[]; models?: string[] }
export const actions: Action[]
export function uuid(value: unknown): value is string
export function deviceName(value: unknown): value is string
export function controlAddress(value: unknown): string
export function createClient(config: TargetConfig, key: object, options?: {readMs?:number;commitMs?:number}): {
  discover(): Promise<string>
  send(epoch: string, intent: 'status' | 'preview' | 'commit' | 'result', operation?: Operation): Promise<TargetReply>
}
export function stateOf(reply: TargetReply,now?:number): ControlState | null
export function permissionOf(reply: TargetReply,state: ControlState | null): Permission
