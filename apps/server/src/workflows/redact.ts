/**
 * Credentials a workflow step may carry: URL user info, query values, fragments and every HTTP header value.
 * Used wherever a step's configuration or recorded input leaves the database for something other than running
 * the step: shareable exports and the chat model's prompt.
 */

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => value !== null && typeof value === 'object' && !Array.isArray(value);

export function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    const names = [...url.searchParams.keys()];
    url.search = '';
    for (const name of names) url.searchParams.append(name, '[REDACTED]');
    url.hash = '';
    return url.toString();
  } catch {
    return '[redacted invalid URL]';
  }
}

/** A copy of a node config (or a step's recorded input) with its URL and header values hidden. */
export function redactStepConfig(value: unknown): unknown {
  if (!isRec(value)) return value;
  const config = { ...value };
  if (typeof config.url === 'string') config.url = redactUrl(config.url);
  if (isRec(config.headers)) config.headers = Object.fromEntries(Object.keys(config.headers).map((name) => [name, '[REDACTED]']));
  return config;
}

export function redactWorkflowGraph(value: unknown): unknown {
  if (!isRec(value) || !Array.isArray(value.nodes)) return value;
  return { ...value, nodes: value.nodes.map((node) => (isRec(node) && isRec(node.config) ? { ...node, config: redactStepConfig(node.config) } : node)) };
}
