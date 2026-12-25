import { one, type Db } from '../db.js';
import { HttpError, notFound } from '../http.js';
import { validCron, type WorkflowEngine, type WorkflowRow } from './engine.js';

/** Enable or disable a workflow and keep its persisted state aligned with scheduling. */
export async function setWorkflowEnabled(db: Db, engine: Pick<WorkflowEngine, 'validate' | 'schedule' | 'unschedule'>, id: string, enabled: boolean, scheduleRequired = false): Promise<WorkflowRow> {
  const current = await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [id]);
  if (!current) throw notFound('工作流');
  if (enabled) {
    if (scheduleRequired && current.trigger.type !== 'schedule') throw new HttpError(400, 'INVALID_TRIGGER', '此自动检查必须使用定时触发器，请修正工作流触发器后重试');
    if (current.trigger.type === 'schedule' && (!current.trigger.cron || !validCron(current.trigger.cron, current.trigger.timezone))) {
      throw new HttpError(400, 'INVALID_CRON', '定时表达式无效，请修正工作流触发器后重试');
    }
    const issues = engine.validate(current.graph, { mapId: current.map_id });
    if (issues.length) throw new HttpError(400, 'WORKFLOW_INVALID', `请先修复流程：${issues[0].message}`);
  }

  const row = enabled
    ? await one<WorkflowRow>(db, 'UPDATE workflows SET enabled=true, updated_at=now() WHERE id=$1 AND graph=$2::jsonb AND trigger=$3::jsonb AND map_id IS NOT DISTINCT FROM $4 RETURNING *', [id, JSON.stringify(current.graph), JSON.stringify(current.trigger), current.map_id])
    : await one<WorkflowRow>(db, 'UPDATE workflows SET enabled=false, updated_at=now() WHERE id=$1 RETURNING *', [id]);
  if (!row) throw new HttpError(409, 'WORKFLOW_CONFLICT', '流程在启用前已有新修改，请重新加载并重试');
  try {
    await engine.schedule(row);
  } catch (error) {
    engine.unschedule(id);
    // Guard rollback so a concurrent edit is not overwritten.
    await db.query(
      'UPDATE workflows SET enabled=$2, next_run_at=$3 WHERE id=$1 AND enabled=$4 AND trigger=$5::jsonb AND date_trunc(\'milliseconds\', updated_at)=date_trunc(\'milliseconds\', $6::timestamptz)',
      [id, current.enabled, current.next_run_at, enabled, JSON.stringify(current.trigger), row.updated_at],
    ).catch(() => {});
    throw error;
  }
  const fresh = await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [id]);
  if (!fresh) throw notFound('工作流');
  return fresh;
}
