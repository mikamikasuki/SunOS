export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export interface ModelRef { providerId: string; model: string; effort?: Effort | null }
export type CostSource = 'provider_reported' | 'public_list_estimate' | 'local' | 'unknown' | 'mixed';
export interface Usage { inputTokens: number; outputTokens: number; costUsd: number | null; costSource?: CostSource }

export interface Provider {
  id: string; kind: 'ollama' | 'openai_compatible' | 'anthropic' | 'claude_cli' | 'codex_cli'; name: string; location: 'local' | 'remote';
  baseUrl: string | null; hasApiKey: boolean; models: { id: string; label?: string }[]; enabled: boolean;
}
export interface ModelSettings { default: ModelRef | null; features: Record<string, ModelRef | null> }

export type MapKind = 'life' | 'knowledge' | 'mind' | 'invest';
export type NodeStatus = 'todo' | 'doing' | 'done' | 'skipped';
export interface MapStats { nodes: number; done: number; doing: number; percent: number; dueSoon: number }
export interface MapSummary {
  id: string; kind: MapKind; title: string; description: string; icon: string; color: string; meta: Record<string, any>;
  archived: boolean; createdAt: string; updatedAt: string; stats?: MapStats;
}
export interface Resource { title: string; url: string; type: string; verification?: 'unverified' | 'verified' | 'user' }
export interface KeyResult { id: string; title: string; current: number; target: number; unit: string }
export interface Review { interval: number; ease: number; reps: number; due: string; lastGrade?: number; lastReviewed?: string }
export interface MapNode {
  id: string; mapId: string; parentId: string | null; position: number; kind: string; title: string; summary: string; notes: string;
  status: NodeStatus; priority: number; dueDate: string | null; collapsed: boolean; createdAt: string; updatedAt: string;
  data: { resources?: Resource[]; keyResults?: KeyResult[]; review?: Review; estimate?: string; level?: string; lessons?: Lesson[]; source?: { scoutId: string | null; runId: string | null }; [k: string]: unknown };
  progress?: { done: number; total: number }; task?: { id: string; status: string } | null;
}
export interface Lesson {
  layer: number; title: string; oneLiner: string; intuition: string; explanation: string; example: string; misconceptions: string[];
  connections: { title: string; relation: string }[]; checkQuestions: string[]; deeperTopics: { title: string; summary: string }[]; createdAt: string;
}
export interface Atlas {
  oneLiner?: string; overview?: string; whyLearn?: string; history?: { when: string; event: string }[]; people?: { name: string; contribution: string }[];
  misconceptions?: { myth: string; truth: string }[]; adjacent?: { field: string; relation: string }[]; glossary?: { term: string; definition: string }[];
  frontier?: { question: string; note: string }[]; starterQuestions?: string[];
  paths?: { name: string; audience: string; duration: string; description: string; steps: { title: string; why: string; nodeId: string }[] }[];
}
export interface Generation { status: 'running' | 'done' | 'failed'; stage: 'reality' | 'draft' | 'overview' | 'branches' | 'deepen' | 'reconcile' | 'paths' | 'done'; branchesDone: number; branchesTotal: number; errors: string[]; error?: string; workerActive?: boolean; deepen?: { calls: number; budget: number; added: number; duplicates: number; saturated: number; stoppedBy: string } }
export interface MapLink { id: string; sourceId: string; targetId: string; kind: 'prerequisite' | 'related' | 'supports'; label: string }
export interface MapDetail { map: MapSummary; nodes: MapNode[]; links: MapLink[]; freshness?: Freshness | null }
/** How old a map's conclusions are and whether they should be re-checked (server maps/freshness.ts). */
export interface Freshness { ageDays: number; since: string; limitDays: number; stale: boolean; reason: string }

export interface Task {
  /** 复利 / 维护 / 消耗: the person's choice, or a code default (map-linked and habits compound); null when unclassified. */
  valueKind?: 'compound' | 'maintain' | 'consume' | null; valueAuto?: boolean;
  id: string; title: string; notes: string; status: 'todo' | 'done'; priority: number; dueDate: string | null;
  mapId: string | null; nodeId: string | null; mapTitle: string | null; source: string; completedAt: string | null; createdAt: string;
  kind?: 'todo' | 'habit' | 'deadline' | 'anniversary'; kit?: string | null; repeat?: { every: 'day' | 'week' | 'month' | 'year'; interval?: number; weekdays?: number[] } | null;
  seriesId?: string | null; meta?: Record<string, any>; streak?: number; daysLeft?: number;
  anniversary?: { together: number; nextAnniversary: string; inDays: number; years: number; milestone: { day: number; date: string; inDays: number } };
}

export type JournalKind = 'note' | 'mood' | 'meal' | 'workout' | 'sleep' | 'reflection' | 'money';
export interface JournalEntry { id: string; date: string; kind: JournalKind; title: string; body: string; data: Record<string, any>; createdAt: string }

export interface InboxItem { id: string; title: string; body: string; source: string; workflowId: string | null; workflowName: string | null; runId: string | null; readAt: string | null; createdAt: string }

export interface FieldSpec {
  key: string; label: string;
  type: 'text' | 'textarea' | 'template' | 'select' | 'number' | 'model' | 'json' | 'map' | 'node' | 'code' | 'boolean' | 'keyvalue' | 'fields';
  options?: { value: string; label: string }[]; placeholder?: string; help?: string; default?: unknown; required?: boolean; showIf?: { key: string; equals: unknown }; advanced?: boolean;
}
export interface OutputSpec { key: string; label: string; kind: 'text' | 'list' | 'number' | 'object' | 'boolean' }
export interface OutputField { name: string; label?: string; type: 'text' | 'number' | 'boolean' | 'list' | 'objects'; description?: string; itemFields?: { name: string; type: 'text' | 'number' }[] }
export interface NodeTypeSpec { type: string; label: string; description: string; category: 'trigger' | 'ai' | 'data' | 'logic' | 'action'; icon: string; fields: FieldSpec[]; outputs: OutputSpec[]; branches?: string[]; needsWeb?: boolean }
export interface WfNode { id: string; type: string; name: string; position: { x: number; y: number }; config: Record<string, any>; retries?: number; onError?: 'stop' | 'continue' }
export interface WfEdge { id: string; source: string; target: string; sourceHandle?: string | null }
export interface WfGraph { nodes: WfNode[]; edges: WfEdge[] }
export interface WfTrigger { type: 'manual' | 'schedule'; cron?: string; timezone?: string }
export interface WfInput { key: string; label: string; type: 'text' | 'textarea' | 'url' | 'number' | 'map'; default?: string; required?: boolean }
export interface Workflow {
  revision?: string;
  /** From the list: what the last successful run did (「添加 5 条待办 · 发到收件箱」) and the cost over 30 days. */
  lastOutcome?: string | null; cost30d?: number | null; unpricedSteps30d?: number;
  role: 'automation' | 'scout'; mapId: string | null; mapTitle: string | null; scout: { mission?: string; focusNodeId?: string | null; templateId?: string };
  id: string; name: string; description: string; icon: string; graph: WfGraph; trigger: WfTrigger; inputs: WfInput[]; enabled: boolean;
  templateId: string | null; lastRunAt: string | null; nextRunAt: string | null; lastStatus: RunStatus | null; runCount: number; createdAt: string; updatedAt: string;
  issues?: { nodeId?: string; message: string }[];
  /** Do not block a run: references to an output or input that does not exist. */
  warnings?: { nodeId?: string; message: string }[];
}
export interface WorkflowTemplate { id: string; name: string; description: string; icon: string; category: string; trigger: WfTrigger; inputs: WfInput[]; nodeCount: number; nodeTypes: string[] }
export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'waiting';
export interface Run { id: string; workflowId: string | null; workflowName?: string; status: RunStatus; trigger: string; input: Record<string, unknown>; output: unknown; error: string | null; usage: Usage; startedAt: string | null; finishedAt: string | null; createdAt: string }
export interface RunStep { id: string; nodeId: string; nodeType: string; status: 'running' | 'succeeded' | 'failed' | 'skipped' | 'waiting'; output: any; error: string | null; usage: any; startedAt: string; finishedAt: string | null }
export interface RunDetail extends Run { graph: WfGraph; steps: RunStep[]; externalEffects?: { id: string; nodeId: string; state: string }[] }

export interface Dashboard {
  date: string; name: string; profileNameInvalid?: boolean; tasks: Task[]; completed: { today: number; week: number } | null; maps: MapSummary[];
  reviews: { nodeId: string; title: string; mapId: string; mapTitle: string; due: string }[];
  inbox: InboxItem[]; journal: JournalEntry[]; workflows: { id: string; name: string; icon: string; nextRunAt: string; lastRunAt: string | null }[];
  /** Things waiting on the user: runs needing an answer, stopped map generations, pending proposals, rechecks. */
  attention?: { kind: 'run' | 'map' | 'proposal' | 'recheck' | 'belief' | 'stale' | 'signal'; title: string; detail: string; href: string }[];
}

export interface ScoutTemplate { id: string; name: string; tagline: string; description: string; icon: string; needsFocus: boolean; usesWeb: boolean; trigger: WfTrigger; inputs: WfInput[]; steps: string[] }
export interface Scout {
  id: string; name: string; description: string; icon: string; templateId: string | null; mission: string; focusNodeId: string | null; focusTitle: string | null;
  trigger: WfTrigger; enabled: boolean; nextRunAt: string | null; lastRunAt: string | null; found: number; steps: number;
  lastRun: { id: string; status: RunStatus; error: string | null; finishedAt: string | null } | null;
  lastReport: { id: string; title: string; excerpt: string } | null;
}

export interface ChatContext { mapId?: string | null; workflowId?: string | null; nodeId?: string | null }
export interface Proposal {
  kind: string; title: string; changes: string[]; status: 'pending' | 'applied' | 'discarded' | 'failed' | 'undone';
  args?: Record<string, any>; edited?: boolean;
  result?: { message: string; href?: string; created?: { table: 'tasks' | 'journal_entries'; ids: string[]; at: string } }; issues?: string[];
}
export interface AskQuestion { id: string; label: string; kind: 'choice' | 'multi' | 'number' | 'text' | 'date'; options?: string[]; unit?: string; placeholder?: string }
export interface Ask { why: string; questions: AskQuestion[]; answers?: Record<string, string> }
export interface ChatBlock { type: 'metrics' | 'bars' | 'line' | 'table' | 'checklist'; title?: string; unit?: string; items?: { label: string; value?: number; unit?: string; note?: string }[]; columns?: string[]; rows?: string[][] }
export interface ChatMessage { id: string; role: 'user' | 'assistant'; content: string; proposals: Proposal[]; ask?: Ask; blocks?: ChatBlock[]; memory?: { facts: string[]; saved?: string[]; replaces?: Record<string, { id: string; text: string }> }; followups?: string[]; error?: { code: string }; feedback?: { rating: 'up' | 'down'; reason?: string; at: string }; sources?: { n: number; source: string; date: string; dataType: string; stake: boolean; weak: boolean }[]; firstPrinciples?: unknown; lawChecks?: LawCheck[]; calc?: DecisionCalc; verified?: VerifiedClaim[]; opposing?: OpposingCase; twoPaths?: import('@/features/thinking/two-paths').TwoPaths; structure?: string; suggest?: { kind: 'first_principles'; topic: string; reason: string }; createdAt: string }
export interface Conversation { id: string; title: string; context: ChatContext; messages: ChatMessage[]; /** A reply is still being written (e.g. after the tab was closed mid-answer). */ replying?: boolean; /** The progress steps of that reply so far. */ progress?: { label: string; at: number }[] }
export interface ConversationSummary { id: string; title: string; context: ChatContext; last: string; updatedAt: string; /** A reply is still being written. */ replying?: boolean }

export interface HealthTargets { kcal: number | null; proteinG: number | null; carbsG: number | null; fatG: number | null; fiberG: number | null; steps: number | null; exerciseMinWeek: number | null; sleepHours: number | null; waterMl: number | null; activeKcal: number | null; bmr: number | null; tdee: number | null; bmi: number | null }
export interface HealthGoal { id: string; title: string; type: string; metric?: string; target?: number | null; start?: number | null; deadline?: string; plan?: string; createdAt: string; done?: boolean; current?: number | null; percent?: number | null }
export interface HealthProfile { goals?: HealthGoal[]; sex?: 'male' | 'female'; birthYear?: number; heightCm?: number; weightKg?: number; activityLevel?: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active'; goal?: 'lose' | 'maintain' | 'gain'; targetWeightKg?: number; conditions?: string; diet?: string; overrides?: Record<string, number> }
export interface HealthDay { date: string; kcalIn: number | null; proteinG: number | null; carbsG: number | null; fatG: number | null; meals: number; missingMealFields?: Record<'kcal' | 'proteinG' | 'carbsG' | 'fatG', number>; missingWorkoutMinutes?: number; missingSleepHours?: number; steps: number | null; activeKcal: number | null; exerciseMin: number | null; exerciseRecorded?: boolean; sleepHours: number | null; restingHr: number | null; hrv: number | null; weightKg: number | null; waterMl: number | null; invalidWaterRecords?: number; mood: number | null; score?: number | null }
export interface HealthReport {
  id: string; kind: 'day' | 'week' | 'month'; createdAt: string; periodStart: string; periodEnd: string; score: number; headline: string; summary: string; highlights: string[];
  concerns: { title: string; detail: string; level: 'info' | 'watch' | 'doctor' }[]; recommendations: { area: string; title: string; action: string; why: string }[];
  sections: { nutrition: string; activity: string; sleep: string; recovery: string }; sunView?: string;
}
export interface HealthDashboard {
  goals: HealthGoal[]; goalRevisions?: string[]; invalidGoals?: number; ambiguousGoalIds?: string[]; date: string; profile: HealthProfile; invalidProfile?: boolean; invalidProfileFields?: string[]; targets: HealthTargets; today: HealthDay; score: { total: number | null; parts: { key: string; label: string; value: number; coverage?: number; missing?: string[] }[] };
  days: HealthDay[]; week: { exerciseMin: number | null; exerciseRecorded?: boolean; missingWorkoutMinutes?: number; sleepAvg: number | null; stepsAvg: number | null; kcalAvg: number | null; restingHrAvg: number | null; hrvAvg: number | null };
  weight: { latest: number | null; latestDate?: string | null; latestSource?: 'measurement' | 'profile' | null; change: number | null; target: number | null };
  meals: JournalEntry[]; workouts: JournalEntry[]; sources: { kind: string; source: string; n: number; last: string }[]; report: HealthReport | null;
}

// ---------- investment analysis ----------
export type InvestUnit = 'pct' | 'pp' | 'money' | 'price' | 'ratio' | 'x' | 'count' | 'days' | 'years' | 'bp' | 'score' | 'shares' | 'level';
export interface InvestFact { id: string; label: string; value: number; unit: InvestUnit; source: string; asOf: string; section: string; ccy?: string; stale?: boolean; display: string }
export interface InvestMissing { label: string; reason: string; section: string }
export interface InvestFacts { subject: string; facts: InvestFact[]; missing: InvestMissing[] }
export interface InvestSource { label: string; asOf: string; stale?: boolean; notes?: string[] }
export interface InvestSection { id: string; label: string; available: boolean; reason?: string; data?: any; sources: string[] }
export interface InvestAsset { input: string; symbol: string; type: string; name: string | null; priceSymbol: string; notes: string[] }
export interface AssetAnalysis { asset: InvestAsset; asOf: string; sections: InvestSection[]; facts: InvestFacts; sources: InvestSource[]; attempts: Record<string, { provider: string; ok: boolean; error?: string }[]>; crossCheck: any }
export interface InvestSettings { keys: Record<string, string | null>; secUserAgent: string | null; baseCurrency: string; privacy: { weightsOnly: boolean; hideTickers: boolean }; noticeSeen: boolean }
export interface InvestNotice { title: string; body: string; privacy: string; fred: string }
export interface Thesis { id: string; mapId: string | null; symbol: string; title: string; thesis: string; evidence: string[]; conditions: { id: string; text: string; factLabel?: string; op?: '<' | '>' | '<=' | '>='; value?: number }[]; status: 'active' | 'broken' | 'closed'; checks: { at: string; asOf: string; results: { id: string; text: string; state: 'ok' | 'triggered' | 'unknown' | 'manual'; detail: string; display?: string }[] }[]; lastCheckedAt: string | null; createdAt: string }

export interface RealityReport {
  comparisonRequested?: boolean;
  missingOptions?: string[];
  asOf: string;
  question: string;
  firstPrinciples: string;
  beliefs: { belief: string; verdict: '成立' | '不成立' | '部分成立' | '证据不足'; reality: string; evidence: { platform: string; url?: string; date?: string; point: string }[] }[];
  signals: { metric: string; value: string; source: string; url?: string; date?: string }[];
  markets?: { option: string; demand: string; competition: string; trend: string; verdict: '更容易' | '差不多' | '更难' | '数据不足'; source: string; url?: string; date?: string }[];
  voices: { platform: string; url?: string; date?: string; gist: string; stance: '支持' | '反对' | '复杂' }[];
  implications: string[];
  caveats: string[];
  searched: { platforms: string[]; queries: string[]; hnComments: number };
  adjudication?: {
    asOf: string;
    claims: { claim: string; producer: string; measuredAt?: string; proximity: string; consequences: string; consequenceCheck: string; counterEvidence: string; finding?: string; stake?: boolean; tilt?: 'optimistic' | 'pessimistic' | 'neutral'; status: 'confirmed' | 'contested' | 'unreliable' | 'unverified'; use: string }[];
    worstCase: string;
    baseRate?: { referenceClass: string; rate: string; source: string } | null;
    opportunities?: { point: string; evidence: string; condition: string; inference?: string; support?: '直接证明' | '间接推测' }[];
    summary: string;
  };
}

export interface LifeOverview {
  situation: string;
  coreProblem: string;
  paths: {
    name: string; summary: string; reality: string; fits: string; cost: string; odds: '高' | '中' | '低';
    // The 探索 decision fields (maps made before 2026-11-18 have none of them).
    reversibility?: string;
    trend?: { direction: '增长' | '平稳' | '萎缩' | '不确定'; why: string };
    crowding?: { level: '拥挤' | '一般' | '空白'; figure: string; edge: string };
    accrues?: string;
    mainstream?: boolean;
    payoff?: { maxLoss: number | null; upside: number | null; upsideBasis: string; smallestTest: string; testCost: number | null };
  }[];
  recommended?: { path: string; why: string };
  sunLens?: { era: string; increments: string[]; breakpoints: { title: string; detail: string }[]; narrative: string; global: string; firstMoves: string[]; risks: string[] };
  decisions: { question: string; recommendation: string; why: string }[];
  priorities: { title: string; why: string }[];
  firstWeek: string[];
  risks: { risk: string; signal: string; response: string }[];
  signals: string[];
  sunView?: string;
  generatedAt?: string;
}

/** 须知 of a life map (meta.lifeEssentials), or the failure of the call that writes it. */
export interface LifeEssentials {
  prerequisites?: { item: string; detail: string }[];
  timeline?: { when: string; what: string }[];
  askWho?: { who: string; ask: string[] }[];
  costs?: { item: string; range: string; note?: string }[];
  faq?: { q: string; a: string }[];
  redFlags?: string[];
  resources?: { title: string; url?: string; kind: string }[];
  generatedAt?: string;
  status?: 'failed';
  error?: string;
}

/** 里程碑对照 of a life map (meta.milestones): each signal against the records, and risks whose early sign showed up. */
export interface LifeMilestones {
  signals: { signal: string; status: 'reached' | 'behind' | 'no_record'; evidence: string; next: string }[];
  warnings: { risk: string; signal: string; evidence: string; response: string }[];
  at: string;
  records: number;
}

/** One of the six rules checked against a conclusion; only flagged ones (warn / violated) are sent. */
export interface LawCheck { law: 'trend' | 'value' | 'crowd' | 'sunk' | 'consensus' | 'facts'; name: string; status: 'ok' | 'warn' | 'violated' | 'na'; finding: string; evidence: string; fix: string; by: 'model' | 'code' }
/** A decision computed by code from sourced inputs (server thinking/decision-calc.ts). */
export interface DecisionCalc {
  unit: string; tolerance: number | null; best: string | null; runnerUp: string | null; pick: string; consistent: boolean; warnings: string[];
  flip: { option: string; threshold: number; current: number; close: boolean } | null;
  premortem?: Premortem[];
  options: { name: string; probability: number; anchored: boolean; steps: { label: string; odds: number; probability: number; source: string }[]; ev: number; ifFails: number; maxLoss: number; bearable: boolean | null; reversible: boolean; signalMonths: number; dominatedBy: string | null }[];
}
/** 事前验证: a likely cause of failure, its early signal, and a stop line (measurable when it has a number). */
export interface Premortem { cause: string; signal: string; stopLine: string; measurable: boolean }
/** One factual claim of a decision answer, checked against its reality check by a call that never saw the answer. */
export interface VerifiedClaim { claim: string; verdict: 'supported' | 'unsupported' | 'contradicted'; evidence: number | null; note: string }
/** The strongest case for the runner-up option of a major decision, and whether the answer responded to it. */
export interface OpposingCase { option: string; points: { point: string; basis: string }[]; responded: boolean }
