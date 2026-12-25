export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const core = (window as unknown as { __TAURI__?: { core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> } } }).__TAURI__?.core;
  return core ? core.invoke<T>(command, args) : Promise.reject(new Error('请在 SunOS 桌面应用中打开本地功能'));
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : typeof error === 'object' && error && 'code' in error ? String(error.code) : String(error);
