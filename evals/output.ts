import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Runtime reports are private state, separate from replay fixtures and source files. */
export function evaluationOutputDirectory() {
  const directory = resolve(process.env.SUNOS_EVAL_RESULTS_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'sunos', 'evals'));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export function writeEvaluationReport(file: string, content: string) {
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
}
