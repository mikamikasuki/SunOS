import { rememberedFacts } from '../personal-profile.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { discoverModels } from '../ai/providers.js';
import { getModelSettings, getThinking, listProviders, type ModelSettings, type ProviderRecord } from '../ai/index.js';
import { sunxueGuardrails, sunxuePrinciples, userFramework } from '../thinking/sunxue.js';
import { one, rows, tx, type Queryable } from '../db.js';
import { HttpError, modelRef, notFound, parse, type Route } from '../http.js';

const providerInput = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/, '只能包含小写字母、数字和连字符').optional(),
  kind: z.enum(['ollama', 'openai_compatible', 'anthropic', 'claude_cli', 'codex_cli']),
  name: z.string().min(1).max(60),
  location: z.enum(['local', 'remote']),
  baseUrl: z.string().max(300).nullable().optional(),
  apiKey: z.string().max(500).nullable().optional(),
  models: z.array(z.object({ id: z.string().min(1), label: z.string().optional() })).max(100).optional(),
  enabled: z.boolean().optional(),
});

export const personalProfileSchema = z.object({ name: z.string().max(40), about: z.string().max(2000) });

/** API keys never leave the server; clients only learn whether one is stored. */
export function publicProvider(p: ProviderRecord) {
  return { id: p.id, kind: p.kind, name: p.name, location: p.location, baseUrl: p.base_url, hasApiKey: Boolean(p.api_key), models: p.models, enabled: p.enabled };
}

export const settingsRoutes: Route = (app, { db, ai }) => {
  const validateModelProviders = async (client: Queryable, value: Partial<ModelSettings>) => {
    const ids = [...new Set([value.default, ...Object.values(value.features ?? {})].flatMap((ref) => ref ? [ref.providerId] : []))];
    if (!ids.length) return;
    const configured = await rows<{ id: string; kind: string }>(client, 'SELECT id,kind FROM providers WHERE id=ANY($1::text[]) FOR KEY SHARE', [ids]);
    const missing = ids.find((id) => !configured.some((provider) => provider.id === id));
    if (missing) throw new HttpError(400, 'PROVIDER_NOT_FOUND', `模型服务「${missing}」不存在，请先添加该服务`);
    for (const ref of [value.default, ...Object.values(value.features ?? {})]) {
      if (ref?.effort === 'ultra' && configured.some((provider) => provider.id === ref.providerId && ['claude_cli', 'anthropic'].includes(provider.kind))) throw new HttpError(400, 'EFFORT_UNSUPPORTED', '这个模型服务不支持 ultra 推理强度，请选择支持的强度');
    }
  };
  app.get('/api/providers', async () => {
    const providers = await listProviders(db);
    return { items: providers.map(publicProvider) };
  });

  app.get('/api/providers/:id/models', async (req) => {
    const { id } = req.params as { id: string };
    const provider = await one<ProviderRecord>(db, 'SELECT * FROM providers WHERE id=$1', [id]);
    if (!provider) throw notFound('模型服务');
    const models = await discoverModels(provider);
    return { items: models };
  });

  app.post('/api/providers', async (req) => {
    const input = parse(providerInput, req.body);
    const id = input.id ?? `${input.kind.replace('_', '-')}-${Math.random().toString(36).slice(2, 7)}`;
    const existing = await one(db, 'SELECT 1 FROM providers WHERE id=$1', [id]);
    if (existing) throw new HttpError(409, 'CONFLICT', '该 ID 已被使用');
    const created = await one<ProviderRecord>(db,
      'INSERT INTO providers(id,kind,name,location,base_url,api_key,models,enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
      [id, input.kind, input.name, input.location, input.baseUrl || null, input.apiKey || null, JSON.stringify(input.models ?? []), input.enabled ?? true]);
    return publicProvider(created!);
  });

  app.patch('/api/providers/:id', async (req) => {
    const { id } = req.params as { id: string };
    const input = parse(providerInput.partial(), req.body);
    const current = await one<ProviderRecord>(db, 'SELECT * FROM providers WHERE id=$1', [id]);
    if (!current) throw notFound('模型服务');
    if (input.id !== undefined && input.id !== current.id || input.kind !== undefined && input.kind !== current.kind) throw new HttpError(400, 'PROVIDER_IMMUTABLE', '服务ID和类型不能通过编辑现有服务更换，请新增对应类型的服务再选择模型');
    const changes: Record<string, unknown> = {};
    if (input.name !== undefined) changes.name = input.name;
    if (input.location !== undefined) changes.location = input.location;
    if (input.baseUrl !== undefined) changes.base_url = input.baseUrl || null;
    if (input.apiKey !== undefined) changes.api_key = input.apiKey || null;
    if (input.models !== undefined) changes.models = JSON.stringify(input.models);
    if (input.enabled !== undefined) changes.enabled = input.enabled;
    const entries = Object.entries(changes);
    if (!entries.length) return publicProvider(current);
    const updated = await one<ProviderRecord>(db,
      `UPDATE providers SET ${entries.map(([column], index) => `${column}=$${index + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, ...entries.map(([, value]) => value)]);
    if (!updated) throw notFound('模型服务');
    return publicProvider(updated!);
  });

  app.delete('/api/providers/:id', async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:provider-bootstrap'))");
      await c.query('DELETE FROM providers WHERE id=$1', [id]);
      await c.query("INSERT INTO settings(key,value) VALUES ('deleted-providers',jsonb_build_object($1::text,true)) ON CONFLICT (key) DO UPDATE SET value=(CASE WHEN jsonb_typeof(settings.value)='object' THEN settings.value ELSE '{}'::jsonb END) || EXCLUDED.value, updated_at=now()", [id]);
    });
    return { ok: true };
  });

  app.post('/api/providers/:id/test', async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ model: z.string().min(1), effort: modelRef.shape.effort }), req.body);
    const result = await ai.generate({ feature: 'settings.test', model: { providerId: id, model: body.model, effort: body.effort ?? null }, prompt: '用一句话（不超过 20 个字）介绍你自己。', maxTokens: 200 });
    return { text: result.text, usage: result.usage, durationMs: result.durationMs };
  });

  app.get('/api/settings/models', async () => getModelSettings(db));

  app.put('/api/settings/models', async (req) => {
    const value = parse(z.object({
      default: modelRef.nullable(),
      features: z.record(z.string(), modelRef.nullable()).default({}),
      expected: z.object({ default: modelRef.nullable(), features: z.record(z.string(), modelRef.nullable()) }),
    }), req.body);
    await tx(db, async (client) => {
      await validateModelProviders(client, value);
      await client.query("INSERT INTO settings(key,value) VALUES ('models','{}'::jsonb) ON CONFLICT (key) DO NOTHING");
      const selected = await one<{ value: ModelSettings }>(client, "SELECT value FROM settings WHERE key='models' FOR UPDATE");
      const current = selected?.value ?? { default: null, features: {} };
      const expected = value.expected;
      const currentFeatures = current.features ?? {};
      const expectedFeatures = expected.features ?? {};
      if (!isDeepStrictEqual(current.default ?? null, expected.default ?? null) ||
          !isDeepStrictEqual(currentFeatures, expectedFeatures)) {
        throw new HttpError(409, 'SETTINGS_CONFLICT', '模型设置已被其他窗口修改，请刷新后重新选择');
      }
      const replacement = { default: value.default, features: value.features };
      await client.query("UPDATE settings SET value=$1::jsonb, updated_at=now() WHERE key='models'", [JSON.stringify(replacement)]);
    });
    return { default: value.default, features: value.features };
  });

  app.patch('/api/settings/models', async (req) => {
    const input = parse(z.object({
      default: modelRef.nullable().optional(),
      features: z.record(z.string(), modelRef.nullable()).optional(),
      expected: z.object({ default: modelRef.nullable().optional(), features: z.record(z.string(), modelRef.nullable()).optional() }),
    }).superRefine((value, ctx) => {
      if ('default' in value && !('default' in value.expected)) ctx.addIssue({ code: 'custom', path: ['expected', 'default'], message: '需要提供全局默认模型的读取值以检查冲突' });
      for (const key of Object.keys(value.features ?? {})) {
        if (!Object.hasOwn(value.expected.features ?? {}, key)) ctx.addIssue({ code: 'custom', path: ['expected', 'features', key], message: '需要提供该功能模型的读取值以检查冲突' });
      }
    }), req.body);
    await tx(db, async (client) => {
      await validateModelProviders(client, input);
      // Create the row before locking so concurrent first saves also serialize on this row.
      await client.query("INSERT INTO settings(key,value) VALUES ('models','{}'::jsonb) ON CONFLICT (key) DO NOTHING");
      const selected = await one<{ value: ModelSettings }>(client, "SELECT value FROM settings WHERE key='models' FOR UPDATE");
      const current = selected?.value ?? { default: null, features: {} };
      const expected = input.expected;
      if ('default' in input) {
        const expectedDefault = expected.default ?? null;
        if (!isDeepStrictEqual(current.default ?? null, expectedDefault)) throw new HttpError(409, 'SETTINGS_CONFLICT', '全局默认模型已被其他窗口修改，请刷新后重新选择');
      }
      for (const [key, expectedFeature] of Object.entries(expected.features ?? {})) {
        if (!input.features || !Object.hasOwn(input.features, key)) continue;
        if (!isDeepStrictEqual(current.features?.[key] ?? null, expectedFeature ?? null)) throw new HttpError(409, 'SETTINGS_CONFLICT', `「${key}」模型已被其他窗口修改，请刷新后重新选择`);
      }
      const next = { ...current, ...('default' in input ? { default: input.default } : {}), features: { ...(current.features ?? {}), ...(input.features ?? {}) } };
      await client.query("UPDATE settings SET value=$1::jsonb, updated_at=now() WHERE key='models'", [JSON.stringify(next)]);
    });
    return getModelSettings(db);
  });

  app.get('/api/settings/thinking', async () => ({ ...(await getThinking(db)), framework: userFramework, principles: sunxuePrinciples, guardrails: sunxueGuardrails }));

  app.put('/api/settings/thinking', async (req) => {
    const value = parse(z.object({ mode: z.enum(['sunxue', 'neutral']) }), req.body);
    await db.query("INSERT INTO settings(key,value) VALUES ('thinking',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify(value)]);
    return value;
  });

  /** Facts confirmed from conversations; each can be removed. */
  app.get('/api/settings/memory', async () => ({ facts: await rememberedFacts(db) }));
  app.delete('/api/settings/memory/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    return tx(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:memory'))");
      const facts = (await rememberedFacts(c)).filter((f) => f.id !== id);
      await c.query("INSERT INTO settings(key,value) VALUES ('memory',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [JSON.stringify({ facts })]);
      return { facts };
    });
  });

  app.get('/api/settings/profile', async () => {
    const row = await one<{ value: unknown }>(db, "SELECT value FROM settings WHERE key='profile'");
    return row?.value ?? { name: '', about: '' };
  });

  app.get('/api/settings/profile/inspection', async () => {
    const row = await one<{ value: unknown; raw: string; version: string }>(db, "SELECT value, value::text AS raw, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version FROM settings WHERE key='profile'");
    return { exists: !!row, value: row ? row.value : null, raw: row?.raw ?? null, version: row?.version ?? null };
  });

  app.patch('/api/settings/profile/repair-field', async (req) => {
    const input = parse(z.object({
      version: z.string().regex(/^[0-9a-f]{64}$/),
      field: z.enum(['name', 'about']),
      value: z.string(),
    }).superRefine((v, ctx) => {
      if (v.value.length > (v.field === 'name' ? 40 : 2000)) ctx.addIssue({ code: 'custom', message: '内容超过长度限制', path: ['value'] });
    }), req.body);
    // Preserve each replaced JSONB value without parsing it through JavaScript.
    const saved = await one<{ value: unknown; raw: string; version: string }>(db, `UPDATE settings
      SET value=jsonb_set(jsonb_set(value, ARRAY['_sunosLegacyProfileFieldRepairs'],
        coalesce(value->'_sunosLegacyProfileFieldRepairs', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('field', $2::text, 'value', value->$2::text))),
        ARRAY[$2::text], to_jsonb($3::text)), updated_at=now()
      WHERE key='profile' AND jsonb_typeof(value)='object'
        AND value ? $2::text AND jsonb_typeof(value->$2::text) <> 'string'
        AND (NOT (value ? '_sunosLegacyProfileFieldRepairs') OR jsonb_typeof(value->'_sunosLegacyProfileFieldRepairs')='array')
        AND encode(sha256(convert_to(value::text, 'UTF8')), 'hex')=$1
      RETURNING value, value::text AS raw, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version`,
    [input.version, input.field, input.value]);
    if (!saved) throw new HttpError(409, 'PROFILE_CHANGED', '资料已变化、该字段已可编辑或历史保留字段格式无法识别，请重新读取后核对');
    return { exists: true, ...saved };
  });

  app.patch('/api/settings/profile/repair-shape', async (req) => {
    const input = parse(z.object({ version: z.string().regex(/^[0-9a-f]{64}$/), value: personalProfileSchema }), req.body);
    // Preserve the complete legacy JSONB value inside the new editable object.
    // Compare and replace in one statement so a concurrent edit or restore wins.
    const saved = await one<{ value: unknown; raw: string; version: string }>(db, `UPDATE settings
      SET value=jsonb_build_object('name', $2::text, 'about', $3::text, '_sunosLegacyProfileOriginal', value), updated_at=now()
      WHERE key='profile' AND jsonb_typeof(value) <> 'object'
        AND encode(sha256(convert_to(value::text, 'UTF8')), 'hex')=$1
      RETURNING value, value::text AS raw, encode(sha256(convert_to(value::text, 'UTF8')), 'hex') AS version`,
    [input.version, input.value.name, input.value.about]);
    if (!saved) throw new HttpError(409, 'PROFILE_CHANGED', '资料已变化或已可编辑，请重新读取后再修复');
    return { exists: true, ...saved };
  });

  app.put('/api/settings/profile', async (req) => {
    const value = parse(personalProfileSchema, req.body);
    // A restored profile may contain fields this editor does not know about.
    // Merge only its editable fields and do not erase an unreadable legacy value.
    const saved = await one<{ value: unknown }>(db, `INSERT INTO settings(key,value) VALUES ('profile',$1::jsonb)
      ON CONFLICT (key) DO UPDATE SET value=settings.value || EXCLUDED.value, updated_at=now()
      WHERE jsonb_typeof(settings.value)='object' RETURNING value`, [JSON.stringify(value)]);
    if (!saved) throw new HttpError(409, 'PROFILE_INVALID', '历史个人档案格式无法直接编辑，原始内容仍然保留');
    return saved.value;
  });

  app.patch('/api/settings/profile', async (req) => {
    const { expected, value } = parse(z.object({ expected: z.object({ name: z.string(), about: z.string() }), value: personalProfileSchema }), req.body);
    return tx(db, async (c) => {
      // Reserve a missing row as well, so a concurrent restore or first save
      // cannot slip between the comparison and the write.
      await c.query("INSERT INTO settings(key,value) VALUES ('profile','{\"name\":\"\",\"about\":\"\"}'::jsonb) ON CONFLICT DO NOTHING");
      const saved = await one<{ value: unknown }>(c, `UPDATE settings SET value=value || $1::jsonb, updated_at=now()
        WHERE key='profile' AND jsonb_typeof(value)='object'
          AND coalesce(value->'name', '""'::jsonb) = to_jsonb($2::text)
          AND coalesce(value->'about', '""'::jsonb) = to_jsonb($3::text)
        RETURNING value`, [JSON.stringify(value), expected.name, expected.about]);
      if (!saved) throw new HttpError(409, 'PROFILE_CHANGED', '个人资料已变化或格式无法编辑，请保留草稿并重新加载后再保存');
      return saved.value;
    });
  });

  app.get('/api/usage', async () => {
    await ai.flushRecords();
    const summary = await one<{ calls: number; failed: number; input: number; output: number; cost: number | null; knownCost: number; unpricedCalls: number }>(db,
      `SELECT count(*)::int calls, count(*) FILTER (WHERE NOT ok)::int failed, coalesce(sum(input_tokens),0)::int input,
              coalesce(sum(output_tokens),0)::int output,
              CASE WHEN count(*) FILTER (WHERE cost_usd IS NULL AND cost_source IS DISTINCT FROM 'local')>0 THEN NULL ELSE coalesce(sum(cost_usd),0)::float END cost,
              coalesce(sum(cost_usd),0)::float AS "knownCost", count(*) FILTER (WHERE cost_usd IS NULL AND cost_source IS DISTINCT FROM 'local')::int AS "unpricedCalls"
       FROM ai_calls WHERE created_at > now() - interval '30 days'`);
    const recent = await rows(db, 'SELECT id, feature, provider_id AS "providerId", model, effort, input_tokens AS "inputTokens", output_tokens AS "outputTokens", cost_usd::float AS "costUsd", cost_source AS "costSource", duration_ms AS "durationMs", ok, error, created_at AS "createdAt" FROM ai_calls ORDER BY created_at DESC LIMIT 30');
    const accounting = ai.accounting();
    return { summary: summary ? { ...summary, cost: accounting.pending || accounting.warning ? null : summary.cost } : summary, recent, accounting };
  });
};
