/** Workflow contributions of domain packs, kept apart from domains/index.ts so the maps service stays dependency-free. */
import type { AiService } from '../ai/index.js';
import type { Db } from '../db.js';
import type { PackWorkflows } from './index.js';
import { investNodeTypes, investTemplates } from './invest/workflow.js';

export const packWorkflows: Record<string, PackWorkflows> = {
  invest: { nodeTypes: investNodeTypes, templates: investTemplates },
};

export const packNodeTypes = (db: Db, ai: AiService) => Object.values(packWorkflows).flatMap((p) => p.nodeTypes(db, ai));
export const packTemplates = () => Object.values(packWorkflows).flatMap((p) => p.templates);
