import pg from 'pg';
import type { Db } from '../db.js';

export const importOwnerProtocol = 'pg-session-v1';
export const importLockKey = (id: string) => `sunos:health-import:${id}`;

/** One independent connection owns job locks without occupying the work pool. */
export class HealthImportOwner {
  private connection: Promise<pg.Client> | null = null;
  private client: pg.Client | null = null;
  private jobs = new Map<string, AbortController>();
  private closing = false;

  constructor(private db: Db) {}

  private connect() {
    if (this.closing) throw new Error('服务正在关闭，未启动导入');
    if (!this.connection) {
      const client = new pg.Client(this.db.options);
      this.client = client;
      const lost = () => {
        if (this.client !== client) return;
        this.client = null;
        this.connection = null;
        for (const controller of this.jobs.values()) controller.abort(new Error('导入连接中断，已保留原有数据，请重新上传继续'));
      };
      client.on('error', lost);
      client.on('end', lost);
      this.connection = client.connect().then(() => client).catch(async (error) => {
        lost();
        await client.end().catch(() => {});
        throw error;
      });
    }
    return this.connection;
  }

  async acquire(id: string) {
    const controller = new AbortController();
    this.jobs.set(id, controller);
    let client: pg.Client;
    try {
      client = await this.connect();
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [importLockKey(id)]);
      controller.signal.throwIfAborted();
    } catch (error) {
      this.jobs.delete(id);
      throw error;
    }
    return {
      signal: controller.signal,
      release: async () => {
        this.jobs.delete(id);
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [importLockKey(id)]).catch(() => {});
      },
    };
  }

  async close() {
    this.closing = true;
    for (const controller of this.jobs.values()) controller.abort(new Error('服务关闭，导入被中断，请重新上传继续'));
    const connection = this.connection;
    this.connection = null;
    if (connection) await connection.then((client) => client.end()).catch(() => {});
  }
}
