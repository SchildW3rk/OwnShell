import type { Kysely } from 'kysely';
import type {
  Database,
  HostUpdate,
  HostsTable,
  KeyUpdate,
  KeysTable,
  NewHost,
  NewKey,
} from '../schema';

/** One hop of a host's route: the host itself, then each jump host. */
export type HostRouteHop = Pick<
  HostsTable,
  'id' | 'hostname' | 'port' | 'username' | 'jump_host_id'
>;

/**
 * Host-related database operations
 */
export class HostQueries {
  constructor(private db: Kysely<Database>) {}

  async getAll(): Promise<HostsTable[]> {
    return this.db
      .selectFrom('hosts')
      .selectAll()
      .orderBy('favorite', 'desc')
      .orderBy('sort_order', 'asc')
      .orderBy('created_at', 'desc')
      .execute();
  }

  async getById(id: string): Promise<HostsTable | undefined> {
    return this.db.selectFrom('hosts').selectAll().where('id', '=', id).executeTakeFirst();
  }

  async create(host: NewHost): Promise<void> {
    const hostWithDefaults = {
      ...host,
      connection_type: host.connection_type ?? 'ssh',
      favorite: host.favorite ?? 0,
      folder_id: host.folder_id ?? null,
      sort_order: host.sort_order ?? 0,
    };
    await this.db.insertInto('hosts').values(hostWithDefaults).execute();
  }

  async update(id: string, update: HostUpdate): Promise<void> {
    await this.db.updateTable('hosts').set(update).where('id', '=', id).execute();
  }

  /** The host followed by its jump hosts as stored now (stops at a loop or a missing host). */
  async getRoute(id: string, db: Kysely<Database> = this.db): Promise<HostRouteHop[]> {
    const route: HostRouteHop[] = [];
    let next: string | null = id;
    while (next && !route.some((hop) => hop.id === next)) {
      const hop: HostRouteHop | undefined = await db
        .selectFrom('hosts')
        .select(['id', 'hostname', 'port', 'username', 'jump_host_id'])
        .where('id', '=', next)
        .executeTakeFirst();
      if (!hop) break;
      route.push(hop);
      next = hop.jump_host_id;
    }
    return route;
  }

  /**
   * Stores an SSH host key fingerprint the user confirmed for `route` (from getRoute). Checked and
   * written in one transaction: stores only if no key is stored yet, the host and its jump hosts
   * still match `route` and `isCancelled` is false. Returns the fingerprint on record afterwards
   * (an earlier stored one wins), or null when nothing was stored.
   */
  async claimHostKey(
    id: string,
    fingerprint: string,
    route: HostRouteHop[],
    isCancelled: () => boolean = () => false
  ): Promise<string | null> {
    const target = route[0];
    if (!target || target.id !== id) return null;
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('hosts')
        .select('host_key_fingerprint')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      if (row.host_key_fingerprint) return row.host_key_fingerprint;
      if (JSON.stringify(await this.getRoute(id, trx)) !== JSON.stringify(route)) return null;
      if (isCancelled()) return null;
      const result = await trx
        .updateTable('hosts')
        .set({ host_key_fingerprint: fingerprint, updated_at: Date.now() })
        .where('id', '=', id)
        .where((eb) =>
          eb.or([eb('host_key_fingerprint', 'is', null), eb('host_key_fingerprint', '=', '')])
        )
        .where('hostname', '=', target.hostname)
        .where('port', '=', target.port)
        .where('username', '=', target.username)
        .where('jump_host_id', 'is', target.jump_host_id)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n ? fingerprint : null;
    });
  }

  async delete(id: string): Promise<void> {
    await this.db.deleteFrom('hosts').where('id', '=', id).execute();
  }

  async search(query: string): Promise<HostsTable[]> {
    return this.db
      .selectFrom('hosts')
      .selectAll()
      .where((eb) =>
        eb.or([
          eb('label', 'like', `%${query}%`),
          eb('hostname', 'like', `%${query}%`),
          eb('username', 'like', `%${query}%`),
        ])
      )
      .orderBy('favorite', 'desc')
      .orderBy('sort_order', 'asc')
      .orderBy('created_at', 'desc')
      .execute();
  }
}

/**
 * SSH Key-related database operations
 */
export class KeyQueries {
  constructor(private db: Kysely<Database>) {}

  async getAll(): Promise<KeysTable[]> {
    return this.db.selectFrom('keys').selectAll().orderBy('created_at', 'desc').execute();
  }

  async getById(id: string): Promise<KeysTable | undefined> {
    return this.db.selectFrom('keys').selectAll().where('id', '=', id).executeTakeFirst();
  }

  async create(key: NewKey): Promise<void> {
    await this.db.insertInto('keys').values(key).execute();
  }

  async update(id: string, update: KeyUpdate): Promise<void> {
    await this.db.updateTable('keys').set(update).where('id', '=', id).execute();
  }

  async delete(id: string): Promise<void> {
    await this.db.deleteFrom('keys').where('id', '=', id).execute();
  }

  async getByType(type: 'rsa' | 'ed25519'): Promise<KeysTable[]> {
    return this.db
      .selectFrom('keys')
      .selectAll()
      .where('type', '=', type)
      .orderBy('created_at', 'desc')
      .execute();
  }
}
