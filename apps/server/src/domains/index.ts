/**
 * Domain packs. Each 探图 section (life planning, exploration, mind maps, investing) is a pack that declares its
 * map kind, node kinds, and optionally workflow steps, workflow templates and HTTP routes. The maps service,
 * workflow engine and app read packs from here instead of hard-coding them.
 */
import type { AiService } from '../ai/index.js';
import type { Db } from '../db.js';
import type { NodeType } from '../workflows/types.js';
import type { WorkflowTemplate } from '../workflows/templates.js';

export interface DomainPack {
  id: string;
  mapKind: 'life' | 'knowledge' | 'mind' | 'invest';
  label: string;
  rootKind: string;
  nodeKinds: string[];
  fallbackKind: string;
  nodeKindLabels?: Record<string, string>;
}

/** Workflow steps and templates a pack contributes (see domains/registry.ts). */
export interface PackWorkflows { nodeTypes: (db: Db, ai: AiService) => NodeType[]; templates: WorkflowTemplate[] }

export const corePacks: DomainPack[] = [
  { id: 'life', mapKind: 'life', label: '人生规划', rootKind: 'vision', nodeKinds: ['vision', 'area', 'goal', 'milestone', 'action', 'habit'], fallbackKind: 'action' },
  { id: 'knowledge', mapKind: 'knowledge', label: '探索', rootKind: 'topic', nodeKinds: ['topic', 'module', 'concept', 'project'], fallbackKind: 'concept' },
  { id: 'mind', mapKind: 'mind', label: '思维导图', rootKind: 'idea', nodeKinds: ['idea'], fallbackKind: 'idea' },
  {
    id: 'invest', mapKind: 'invest', label: '投资分析', rootKind: 'asset', fallbackKind: 'evidence',
    nodeKinds: ['asset', 'portfolio', 'section', 'thesis', 'bull', 'bear', 'evidence', 'risk', 'catalyst', 'valuation', 'position'],
    nodeKindLabels: { asset: '标的', portfolio: '组合', section: '分析板块', thesis: '论点', bull: '看多', bear: '看空', evidence: '证据', risk: '风险', catalyst: '催化剂', valuation: '估值', position: '仓位' },
  },
];

export const packFor = (kind: string) => corePacks.find((p) => p.mapKind === kind);
