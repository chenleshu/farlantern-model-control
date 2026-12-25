export type TargetConfig = { url: string; target: string; device: string }
export function validModel(value: unknown): value is string
export function validTarget(value: unknown): value is string
export function deviceName(value: unknown): value is string
export function controlAddress(value: unknown): string
