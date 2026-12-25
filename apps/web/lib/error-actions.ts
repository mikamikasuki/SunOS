/**
 * What the person can do about an error, by its code: one button next to the message. Codes not listed get none;
 * the message itself already says what went wrong (every server error carries a Chinese message).
 */
export interface ErrorAction { label: string; href?: string; retry?: boolean }

const modelSettings: ErrorAction = { label: '去设置模型', href: '/settings#models' };
const providerSettings: ErrorAction = { label: '检查模型服务', href: '/settings#providers' };

const actions: Record<string, ErrorAction> = {
  MODEL_NOT_SELECTED: modelSettings,
  MODEL_REFERENCE_INVALID: modelSettings,
  EFFORT_UNSUPPORTED: modelSettings,
  WEB_UNSUPPORTED: { label: '换一个能联网的模型', href: '/settings#models' },
  MODEL_TIMEOUT_CONFIG: modelSettings,
  PROVIDER_NOT_FOUND: providerSettings,
  PROVIDER_DISABLED: providerSettings,
  PROVIDER_AUTH: providerSettings,
  PROVIDER_MISCONFIGURED: providerSettings,
  PROVIDER_UNREACHABLE: providerSettings,
  CLAUDE_CLI_FAILED: providerSettings,
  NETWORK: { label: '重试', retry: true },
  STREAM_INCOMPLETE: { label: '刷新', retry: true },
  CHAT_LOOKUP_LOOP: { label: '重试', retry: true },
  MODEL_TIMEOUT: { label: '重试', retry: true },
  MODEL_INVALID_JSON: { label: '重试', retry: true },
  PROVIDER_INVALID_RESPONSE: { label: '重试', retry: true },
  MODEL_EMPTY: { label: '重试', retry: true },
  MEMORY_FULL: { label: '整理记住的事', href: '/settings#profile' },
};

export function errorAction(code: string | undefined | null): ErrorAction | null {
  return (code && actions[code]) || null;
}

/** Runs an action: a page link, or reloading the page for retry-type errors outside a form that can resubmit. */
export function runErrorAction(action: ErrorAction, retry?: () => void) {
  if (action.href) window.location.assign(action.href);
  else if (action.retry) (retry ?? (() => window.location.reload()))();
}
