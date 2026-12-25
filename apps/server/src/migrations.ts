export const migrations: { id: string; sql: string }[] = [
  {
    id: '001_core',
    sql: `
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE providers (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('ollama','openai_compatible','anthropic','claude_cli')),
  name text NOT NULL,
  location text NOT NULL CHECK (location IN ('local','remote')),
  base_url text,
  api_key text,
  models jsonb NOT NULL DEFAULT '[]',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feature text NOT NULL,
  provider_id text,
  model text,
  effort text,
  input_tokens integer,
  output_tokens integer,
  cost_usd numeric(12,6),
  duration_ms integer,
  ok boolean NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_calls_created ON ai_calls(created_at DESC);

CREATE TABLE maps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('life','knowledge','mind')),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT 'blue',
  meta jsonb NOT NULL DEFAULT '{}',
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE map_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  map_id uuid NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES map_nodes(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  kind text NOT NULL DEFAULT 'idea',
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done','skipped')),
  priority smallint NOT NULL DEFAULT 0,
  due_date date,
  data jsonb NOT NULL DEFAULT '{}',
  collapsed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX map_nodes_map ON map_nodes(map_id, parent_id, position);

CREATE TABLE map_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  map_id uuid NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  target_id uuid NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'related' CHECK (kind IN ('prerequisite','related','supports')),
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, target_id, kind),
  CHECK (source_id <> target_id)
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','done')),
  priority smallint NOT NULL DEFAULT 0,
  due_date date,
  map_id uuid REFERENCES maps(id) ON DELETE SET NULL,
  node_id uuid REFERENCES map_nodes(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'manual',
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_open ON tasks(status, due_date);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date date NOT NULL DEFAULT current_date,
  kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note','mood','meal','workout','sleep','reflection')),
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX journal_date ON journal_entries(entry_date DESC, created_at DESC);

CREATE TABLE workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT 'workflow',
  graph jsonb NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
  trigger jsonb NOT NULL DEFAULT '{"type":"manual"}',
  inputs jsonb NOT NULL DEFAULT '[]',
  enabled boolean NOT NULL DEFAULT false,
  template_id text,
  last_run_at timestamptz,
  next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  trigger text NOT NULL DEFAULT 'manual',
  input jsonb NOT NULL DEFAULT '{}',
  output jsonb,
  error text,
  usage jsonb NOT NULL DEFAULT '{"inputTokens":0,"outputTokens":0,"costUsd":0}',
  graph jsonb NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_runs_wf ON workflow_runs(workflow_id, created_at DESC);

CREATE TABLE workflow_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  node_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','skipped')),
  input jsonb,
  output jsonb,
  error text,
  usage jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX workflow_steps_run ON workflow_steps(run_id, started_at);

CREATE TABLE inbox_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'system',
  workflow_id uuid REFERENCES workflows(id) ON DELETE SET NULL,
  run_id uuid REFERENCES workflow_runs(id) ON DELETE SET NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inbox_created ON inbox_items(created_at DESC);
`,
  },
  {
    id: '002_scouts_chat',
    sql: `
ALTER TABLE workflows ADD COLUMN map_id uuid REFERENCES maps(id) ON DELETE CASCADE;
ALTER TABLE workflows ADD COLUMN role text NOT NULL DEFAULT 'automation' CHECK (role IN ('automation','scout'));
ALTER TABLE workflows ADD COLUMN scout jsonb NOT NULL DEFAULT '{}';
CREATE INDEX workflows_map ON workflows(map_id);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '新对话',
  context jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL DEFAULT '',
  proposals jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_conv ON chat_messages(conversation_id, created_at);
`,
  },
  {
    id: '003_health',
    sql: `
CREATE TABLE health_metrics (
  id bigserial PRIMARY KEY,
  metric text NOT NULL,
  value double precision NOT NULL,
  unit text NOT NULL DEFAULT '',
  day date NOT NULL,
  recorded_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'manual',
  meta jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (metric, day, source)
);
CREATE INDEX health_metrics_metric_day ON health_metrics(metric, day DESC);

CREATE TABLE health_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  filename text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  stats jsonb NOT NULL DEFAULT '{}',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE health_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('day','week','month')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX health_reports_created ON health_reports(created_at DESC);

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mime text NOT NULL,
  size integer NOT NULL,
  path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    id: '004_invest',
    sql: `
ALTER TABLE maps DROP CONSTRAINT maps_kind_check;
ALTER TABLE maps ADD CONSTRAINT maps_kind_check CHECK (kind IN ('life','knowledge','mind','invest'));

CREATE TABLE invest_cache (
  key text PRIMARY KEY,
  provider text NOT NULL,
  data jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invest_portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  base_currency text NOT NULL DEFAULT 'USD',
  benchmark text NOT NULL DEFAULT 'SPY',
  map_id uuid REFERENCES maps(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invest_holdings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id uuid NOT NULL REFERENCES invest_portfolios(id) ON DELETE CASCADE,
  account text NOT NULL DEFAULT '',
  symbol text NOT NULL,
  name text NOT NULL DEFAULT '',
  asset_class text NOT NULL DEFAULT 'stock',
  currency text NOT NULL DEFAULT 'USD',
  quantity numeric NOT NULL,
  cost_basis numeric,
  price numeric,
  price_date date,
  option_type text CHECK (option_type IN ('call','put')),
  strike numeric,
  expiry date,
  multiplier numeric,
  lots jsonb NOT NULL DEFAULT '[]',
  meta jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invest_holdings_portfolio ON invest_holdings(portfolio_id);

CREATE TABLE invest_theses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  map_id uuid REFERENCES maps(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  title text NOT NULL,
  thesis text NOT NULL DEFAULT '',
  evidence jsonb NOT NULL DEFAULT '[]',
  conditions jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','broken','closed')),
  checks jsonb NOT NULL DEFAULT '[]',
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invest_user_data (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('prices','chain')),
  symbol text NOT NULL,
  label text NOT NULL DEFAULT '',
  as_of date,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, symbol)
);
`,
  },
  {
    id: '005_invest_iv_history',
    sql: `
CREATE TABLE invest_iv_history (
  symbol text NOT NULL,
  day date NOT NULL,
  atm_iv double precision NOT NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, day)
);
`,
  },
  {
    id: '006_lifestyle',
    sql: `
ALTER TABLE tasks ADD COLUMN kind text NOT NULL DEFAULT 'todo' CHECK (kind IN ('todo','habit','deadline','anniversary'));
ALTER TABLE tasks ADD COLUMN kit text;
ALTER TABLE tasks ADD COLUMN repeat jsonb;
ALTER TABLE tasks ADD COLUMN series_id uuid;
ALTER TABLE tasks ADD COLUMN meta jsonb NOT NULL DEFAULT '{}';
CREATE INDEX tasks_series ON tasks(series_id) WHERE series_id IS NOT NULL;
CREATE INDEX tasks_kit ON tasks(kit) WHERE kit IS NOT NULL;
ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_kind_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_kind_check CHECK (kind IN ('note','mood','meal','workout','sleep','reflection','money'));
CREATE TABLE lifestyle_kits (
  id text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    id: '007_daily_brief',
    sql: `
CREATE TABLE daily_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL DEFAULT current_date,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  stage text NOT NULL DEFAULT 'collect',
  theme text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]',
  stats jsonb NOT NULL DEFAULT '{}',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX daily_briefs_created ON daily_briefs(created_at DESC);
`,
  },
  {
    id: '008_codex_cli_provider',
    sql: `
ALTER TABLE providers DROP CONSTRAINT providers_kind_check;
ALTER TABLE providers ADD CONSTRAINT providers_kind_check
  CHECK (kind IN ('ollama','openai_compatible','anthropic','claude_cli','codex_cli'));
`,
  },
  {
    id: '009_workflow_resume_identity',
    sql: `
ALTER TABLE workflow_runs ADD COLUMN resumed_from uuid REFERENCES workflow_runs(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX workflow_runs_resume_once ON workflow_runs(resumed_from) WHERE resumed_from IS NOT NULL;
`,
  },
  {
    id: '010_workflow_local_effects',
    sql: `
CREATE TABLE workflow_local_effects (
  operation_key text PRIMARY KEY,
  output jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    id: '011_asset_deletion_state',
    sql: `ALTER TABLE assets ADD COLUMN deleted_at timestamptz;`,
  },
  {
    id: '012_task_batch_receipts',
    sql: `CREATE TABLE task_batch_receipts (
      request_id uuid PRIMARY KEY,
      input jsonb NOT NULL,
      output jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    id: '013_reflection_input_identity',
    sql: `CREATE UNIQUE INDEX journal_reflection_input_once ON journal_entries(entry_date,(data->>'reflectionInputKey')) WHERE kind='reflection' AND data ? 'reflectionInputKey';`,
  },
  {
    id: '014_workflow_request_identity',
    sql: `ALTER TABLE workflow_runs ADD COLUMN request_key text;
CREATE UNIQUE INDEX workflow_runs_request_once ON workflow_runs(workflow_id,request_key) WHERE request_key IS NOT NULL;`,
  },
  {
    id: '015_brief_request_identity',
    sql: `ALTER TABLE daily_briefs ADD COLUMN request_key text, ADD COLUMN request_input jsonb;
CREATE UNIQUE INDEX daily_briefs_request_once ON daily_briefs(request_key) WHERE request_key IS NOT NULL;`,
  },
  {
    id: '016_workflow_external_effects',
    sql: `CREATE TABLE workflow_external_effects (
      operation_key text PRIMARY KEY,
      root_run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      node_id text NOT NULL,
      request_fingerprint text NOT NULL,
      state text NOT NULL CHECK (state IN ('dispatched','unknown','retryable','succeeded')),
      result jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    id: '017_client_operation_receipts',
    sql: `CREATE TABLE client_operations (
      id uuid PRIMARY KEY,
      scope text NOT NULL,
      request jsonb NOT NULL,
      result jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    id: '018_restore_asset_files',
    sql: `CREATE TABLE restore_asset_files (
      path text PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    id: '019_invest_price_history_revisions',
    sql: `CREATE TABLE invest_price_history_revisions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source_id uuid NOT NULL,
      symbol text NOT NULL,
      label text NOT NULL,
      as_of date,
      data_text text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
CREATE INDEX invest_price_history_revisions_symbol ON invest_price_history_revisions(symbol, created_at DESC);`,
  },
  {
    // Per-message extras for the chat: questions the assistant asks (and the answers), content blocks, follow-ups.
    id: '020_chat_message_meta',
    sql: `ALTER TABLE chat_messages ADD COLUMN meta jsonb NOT NULL DEFAULT '{}';`,
  },
  {
    // A run stops at an ask_user / approve step and waits for the person; answering continues it in a new run.
    id: '021_workflow_waiting',
    sql: `ALTER TABLE workflow_runs DROP CONSTRAINT IF EXISTS workflow_runs_status_check;
ALTER TABLE workflow_runs ADD CONSTRAINT workflow_runs_status_check CHECK (status IN ('queued','running','succeeded','failed','cancelled','waiting'));
ALTER TABLE workflow_steps DROP CONSTRAINT IF EXISTS workflow_steps_status_check;
ALTER TABLE workflow_steps ADD CONSTRAINT workflow_steps_status_check CHECK (status IN ('running','succeeded','failed','skipped','waiting'));`,
  },
  {
    // 判断簿: judgments the user commits to, with the conditions that would change them and a date to check them
    // against reality. A revised judgment is a new row pointing at the one it replaced (previous_id).
    id: '022_beliefs',
    sql: `CREATE TABLE beliefs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      statement text NOT NULL,
      basis text NOT NULL DEFAULT '',
      confidence text NOT NULL DEFAULT '中' CHECK (confidence IN ('高','中','低')),
      conditions text NOT NULL DEFAULT '',
      recheck_on date,
      source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','chat','first_principles','map','brief','journal')),
      source_ref jsonb NOT NULL DEFAULT '{}',
      map_id uuid REFERENCES maps(id) ON DELETE SET NULL,
      previous_id uuid,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','confirmed','refuted','revised')),
      reviews jsonb NOT NULL DEFAULT '[]',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
CREATE INDEX beliefs_recheck ON beliefs(recheck_on) WHERE status = 'active';`,
  },
  {
    // The probability a judgment was given (0-1), so its outcome can be scored (Brier); null for judgments stated
    // only as 高/中/低.
    id: '023_belief_probability',
    sql: `ALTER TABLE beliefs ADD COLUMN probability real CHECK (probability IS NULL OR (probability >= 0 AND probability <= 1));`,
  },
  {
    // 孙学每日修炼: the six daily items the user set. Automatic evidence is computed from other tables; this keeps only
    // what the person checks by hand, with a one-line note, per day.
    id: '024_training_days',
    sql: `CREATE TABLE training_days (
      day date PRIMARY KEY,
      manual jsonb NOT NULL DEFAULT '{}',
      updated_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    id: '025_ai_cost_provenance',
    sql: `ALTER TABLE ai_calls ADD COLUMN cost_source text;`,
  },
  {
    id: '026_workflow_run_history',
    sql: `ALTER TABLE workflow_runs ADD COLUMN workflow_name text;
UPDATE workflow_runs r SET workflow_name = w.name FROM workflows w WHERE w.id = r.workflow_id;
ALTER TABLE workflow_runs ALTER COLUMN workflow_name SET NOT NULL;
ALTER TABLE workflow_runs ALTER COLUMN workflow_id DROP NOT NULL;
ALTER TABLE workflow_runs DROP CONSTRAINT workflow_runs_workflow_id_fkey;
ALTER TABLE workflow_runs ADD CONSTRAINT workflow_runs_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE SET NULL;`,
  },
  {
    // 健身目标 (薄肌、减脂、增力、耐力、保持健康): the goal, the AI training plan and the latest AI progress analysis. The
    // checks behind the analysis are computed on every read (health/training.ts) and only copied here as the evidence the
    // analysis was written from.
    id: '027_fitness_goals',
    sql: `CREATE TABLE fitness_goals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL CHECK (kind IN ('lean_muscle','fat_loss','strength','endurance','general')),
      title text NOT NULL,
      note text NOT NULL DEFAULT '',
      places jsonb NOT NULL DEFAULT '[]',
      days_per_week int NOT NULL DEFAULT 3 CHECK (days_per_week BETWEEN 1 AND 7),
      minutes_per_session int NOT NULL DEFAULT 45 CHECK (minutes_per_session BETWEEN 10 AND 240),
      start_date date NOT NULL DEFAULT CURRENT_DATE,
      deadline date,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','archived')),
      plan jsonb,
      analysis jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
];
