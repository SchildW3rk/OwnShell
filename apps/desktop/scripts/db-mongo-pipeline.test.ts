import assert from 'node:assert/strict';
import { test } from 'node:test';
import { __testIpcMainHandlers } from 'electron';
import { createDb } from './team-test-helpers';
import { cryptoManager } from '../electron/security/crypto';
import { BackupManager, parseVaultJson } from '../electron/backup/backup-manager';
import { countVaultItems } from '../electron/backup/types';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { setupMongoQueryHandlers } from '../electron/ipc/database-explorer/mongo-queries';
import { parseAggregationPipeline, withResultLimit } from '../electron/db-explorer/mongo-pipeline';
import { mongoPipelineWrites } from '../electron/db-explorer/read-only-guard';
import { buildQuery, condition, group, initialQuery, kinds, stage } from '../src/components/db-explorer/mongodb-browser/mongo-query';

const frame = { url: 'ownshell://app/index.html' };
const event = { senderFrame: frame, sender: { mainFrame: frame } };
const invoke = (action: string, params: object) =>
  __testIpcMainHandlers.get('mongodb:' + action)(event, params);

test('named MongoDB drafts survive reconnects without exposing or overwriting other drafts', async (t) => {
  const db = createDb();
  t.after(async () => { cryptoManager.lock(); await db.destroy(); });
  cryptoManager.init(db);
  const { recoveryKey } = await cryptoManager.initialize(crypto.randomUUID());
  setupMongoQueryHandlers(db);
  const config = { id: 'profile1', database: 'catalog' };
  t.mock.method(dbConnectionManager, 'getConnectionInfo', () => ({ status: 'connected', type: 'mongodb', config }));
  const target = { connectionId: 'session1', collection: 'drinks' };
  const match = stage('match');
  const lookup = stage('lookup');
  assert.ok(match.kind === 'match' && lookup.kind === 'lookup');
  match.filter.children.push({ ...group(), join: '$or', children: [{ ...condition(), value: 'sampleValue' }] });
  lookup.pipeline = [match, ...kinds.map(stage)];
  lookup.enabled = false;
  const draft = { preferFind: false, stages: [lookup, ...initialQuery('{"rating":4}')] };
  const save = { ...target, name: '  My pipeline  ', draft: JSON.stringify(draft) };
  const result = await invoke('save-query', save);
  assert.equal(result.success, true);
  const previous = result.data;
  assert.equal(previous.name, 'My pipeline');
  assert.equal(previous.stepCount, draft.stages.length);
  const rows = () => db.selectFrom('app_settings').selectAll().where('key', 'like', 'mongoQueries.v1.%').execute();
  assert.doesNotMatch(JSON.stringify(await rows()), /My pipeline|sampleValue|drinks/);
  target.connectionId = 'session2';
  assert.deepEqual((await invoke('list-queries', target)).data, [previous]);
  const open = { ...target, id: previous.id };
  assert.deepEqual((await invoke('open-query', open)).data.draft, draft);
  assert.equal((await invoke('open-query', { ...open, collection: 'other' })).success, false);
  config.id = 'profile2';
  assert.deepEqual((await invoke('list-queries', target)).data, []);
  config.id = 'profile1';
  assert.equal((await invoke('save-query', { ...save, name: 'MY PIPELINE' })).error, 'duplicate');
  assert.equal((await invoke('save-query', { ...save, previous, draft: '{"stages":[{}]}' })).success, false);
  const edited = { ...draft, preferFind: true };
  const updated = await invoke('save-query', { ...save, previous, draft: JSON.stringify(edited) });
  assert.equal(updated.data.id, previous.id);
  assert.equal((await invoke('save-query', { ...save, previous })).error, 'conflict');
  assert.deepEqual((await invoke('open-query', open)).data.draft, edited);
  cryptoManager.lock();
  assert.equal((await invoke('list-queries', target)).success, false);
  assert.equal((await cryptoManager.resetWithRecoveryKey(recoveryKey, crypto.randomUUID())).success, true);
  assert.deepEqual(await rows(), []);
});

test('vault restores editable queries under a new master key and preserves them on legacy imports', async (t) => {
  const source = createDb();
  const destination = createDb();
  t.after(async () => {
    cryptoManager.lock();
    await source.destroy();
    await destination.destroy();
  });
  const config = { id: 'mongo', database: 'catalog' };
  t.mock.method(dbConnectionManager, 'getConnectionInfo', () => ({ status: 'connected', type: 'mongodb', config }));
  cryptoManager.init(source);
  await cryptoManager.initialize(crypto.randomUUID());
  setupMongoQueryHandlers(source);
  const lookup = stage('lookup');
  assert.ok(lookup.kind === 'lookup');
  lookup.pipeline = [...initialQuery('{"active":true}'), { ...stage('count'), enabled: false }];
  const draft = { preferFind: false, stages: [lookup] };
  const save = { connectionId: 'original', collection: 'drinks', name: 'Draft A', draft: JSON.stringify(draft) };
  const first = await invoke('save-query', save);
  assert.ok(first.success);
  assert.ok((await invoke('save-query', { ...save, name: 'Draft B' })).success);
  assert.ok((await invoke('save-query', { ...save, collection: 'other' })).success);
  const password = crypto.randomUUID();
  const file = await new BackupManager(source).exportVault(password);
  cryptoManager.lock();

  cryptoManager.init(destination);
  const newPassword = crypto.randomUUID();
  await cryptoManager.initialize(newPassword);
  setupMongoQueryHandlers(destination);
  const manager = new BackupManager(destination);
  const vault = await manager.decryptVault(file, password);
  assert.equal(countVaultItems(vault).mongoQueries, 3);
  const { mongoQueries, ...legacy } = vault;
  assert.ok(mongoQueries);
  const group = mongoQueries[0];
  const item = group.queries[0];
  for (const invalid of [
    [{ ...group, scope: 'masterPassword' }],
    [group, group],
    [{ ...group, queries: [item, item] }],
    [{ ...group, queries: [{ ...item, draft: { stages: [null] } }] }],
  ]) {
    assert.throws(() => parseVaultJson(JSON.stringify({ ...legacy, mongoQueries: invalid })), /Invalid vault/);
  }
  // Restore pre-count backups too. Rebuild the summary from the validated draft.
  for (const group of mongoQueries) for (const query of group.queries) delete query.stepCount;
  await manager.restoreVault(vault);
  cryptoManager.lock();
  assert.ok(await cryptoManager.unlock(newPassword));
  const target = { connectionId: 'new-session', collection: 'drinks' };
  const entries = await invoke('list-queries', target);
  assert.deepEqual(entries.data.map((entry: { name: string }) => entry.name), ['Draft B', 'Draft A']);
  const open = { ...target, id: first.data.id };
  assert.deepEqual((await invoke('open-query', open)).data, { entry: first.data, draft });
  const edited = { ...draft, preferFind: true };
  assert.ok((await invoke('save-query', { ...save, ...target, previous: first.data, draft: JSON.stringify(edited) })).success);
  await manager.restoreVault(legacy);
  assert.deepEqual((await invoke('open-query', open)).data.draft, edited);
  await manager.restoreVault({ ...legacy, mongoQueries: [] });
  assert.deepEqual((await invoke('list-queries', target)).data, []);
});

test('pipeline parser accepts arrays and single stages, rejects malformed ones', () => {
  assert.deepEqual(parseAggregationPipeline('[{"$match": {"a": 1}}, {"$limit": 5}]'), {
    ok: true,
    pipeline: [{ $match: { a: 1 } }, { $limit: 5 }],
  });
  assert.deepEqual(parseAggregationPipeline('{"$count": "n"}'), { ok: true, pipeline: [{ $count: 'n' }] });
  assert.deepEqual(parseAggregationPipeline('[{"$match": {}'), { ok: false, error: 'json' });
  assert.deepEqual(parseAggregationPipeline('[]'), { ok: false, error: 'empty' });
  assert.deepEqual(parseAggregationPipeline('[{"$match": {}}, {"match": {}}]'), { ok: false, error: 'stage', stage: 2 });
  assert.deepEqual(parseAggregationPipeline('[{"$match": {}, "$out": "x"}]'), { ok: false, error: 'stage', stage: 1 });
  assert.deepEqual(parseAggregationPipeline('[1]'), { ok: false, error: 'stage', stage: 1 });
  assert.equal(parseAggregationPipeline(JSON.stringify(Array(101).fill({ $limit: 1 }))).ok, false);
});

test('result cap is appended unless the pipeline writes', () => {
  assert.deepEqual(withResultLimit([{ $match: {} }], 3), [{ $match: {} }, { $limit: 3 }]);
  assert.deepEqual(withResultLimit([{ $match: {} }, { $out: 'x' }], 3), [{ $match: {} }, { $out: 'x' }]);
  assert.deepEqual(withResultLimit([{ $merge: { into: 'x' } }], 3), [{ $merge: { into: 'x' } }]);
});

test('read-only guard spots $out/$merge in any key of any stage', () => {
  assert.equal(mongoPipelineWrites([{ $match: {} }, { $group: { _id: '$a' } }]), false);
  assert.equal(mongoPipelineWrites([{ $match: {} }, { $out: 'copy' }]), true);
  // Writes hidden in sub-pipelines are caught too.
  assert.equal(mongoPipelineWrites([{ $facet: { x: [{ $out: 'copy' }] } }]), true);
  assert.equal(mongoPipelineWrites([{ $lookup: { from: 'a', as: 'b', pipeline: [{ $merge: { into: 'c' } }] } }]), true);
  assert.equal(mongoPipelineWrites([{ $unionWith: { coll: 'a', pipeline: [{ $facet: { y: [{ $out: 'd' }] } }] } }]), true);
  assert.equal(mongoPipelineWrites([{ $lookup: { from: 'a', as: 'b', pipeline: [{ $match: {} }] } }, { $facet: { x: [{ $count: 'n' }] } }]), false);
  assert.equal(mongoPipelineWrites([{ $merge: { into: 'copy' } }]), true);
  // A malformed stage from a tampered IPC call still counts.
  assert.equal(mongoPipelineWrites([{ $match: {}, $out: 'copy' }]), true);
});

test('visual filters preserve nested conditions, value types and repeated fields', () => {
  const match = stage('match');
  assert.ok(match.kind === 'match');
  const rating = { ...condition(), field: 'rating', value: '4', op: '$gte' } as const;
  match.filter.children = [
    rating,
    { ...rating, op: '$lte', value: '5' },
    {
      ...group(),
      join: '$or',
      children: [
        { ...condition(), field: 'category.code', format: 'string', value: '42' },
        { ...condition(), field: 'tags', op: '$in', value: '["hot","cold"]', negate: true },
      ],
    },
    {
      ...group(),
      join: '$elemMatch',
      field: 'variants',
      children: [
        { ...condition(), field: 'available', value: 'true' },
        { ...condition(), field: 'price', op: '$lt', value: '2.5' },
      ],
    },
  ];
  const plan = buildQuery('odd."name', [match, stage('sort'), stage('skip'), stage('limit')], true);
  assert.equal(plan.errors.size, 0);
  assert.deepEqual(plan.find, {
    filter: {
      $and: [
        { rating: { $gte: 4 } },
        { rating: { $lte: 5 } },
        { $or: [{ 'category.code': { $eq: '42' } }, { tags: { $not: { $in: ['hot', 'cold'] } } }] },
        {
          variants: {
            $elemMatch: { $and: [{ available: { $eq: true } }, { price: { $lt: 2.5 } }] },
          },
        },
      ],
    },
    sort: { _id: 1 },
    skip: 0,
    limit: 50,
  });
  assert.equal(plan.find?.filter, plan.pipeline[0].$match);
  assert.ok(
    plan.parts[0].text.startsWith('db.getCollection(' + JSON.stringify('odd."name') + ').find(')
  );
  assert.deepEqual(
    plan.parts.slice(1).map((p) => p.text.trim()),
    ['.sort({ "_id": 1 })', '.skip(0)', '.limit(50)']
  );
});

test('query builder switches to aggregation for joins, BSON and order-sensitive operations', () => {
  const lookup = stage('lookup');
  const match = stage('match');
  assert.ok(lookup.kind === 'lookup' && match.kind === 'match');
  match.filter.children = [{ ...condition(), field: 'active', op: '$exists', value: 'true' }];
  lookup.from = 'categories';
  lookup.local = 'categoryId';
  lookup.alias = 'category';
  lookup.pipeline = [match];
  const unwind = stage('unwind');
  const grouped = stage('group');
  assert.ok(unwind.kind === 'unwind' && grouped.kind === 'group');
  unwind.field = 'category';
  grouped.field = 'category.name';
  grouped.metrics.push({ id: 'm', name: 'avgPrice', op: '$avg', field: 'price' });
  const joined = buildQuery('drinks', [lookup, unwind, grouped, stage('limit')], true);
  assert.equal(joined.errors.size, 0);
  assert.equal(joined.find, undefined);
  assert.deepEqual(joined.pipeline, [
    {
      $lookup: {
        from: 'categories',
        localField: 'categoryId',
        foreignField: '_id',
        as: 'category',
        pipeline: [{ $match: { active: { $exists: true } } }],
      },
    },
    { $unwind: { path: '$category', preserveNullAndEmptyArrays: false } },
    { $group: { _id: '$category.name', total: { $sum: 1 }, avgPrice: { $avg: '$price' } } },
    { $limit: 50 },
  ]);
  assert.deepEqual(
    JSON.parse(
      '[' +
        joined.parts
          .slice(1, -1)
          .map((p) => p.text)
          .join('') +
        ']'
    ),
    joined.pipeline
  );
  assert.equal(buildQuery('items', [stage('limit'), stage('sort')], true).find, undefined);
  match.filter.children = [
    { ...condition(), field: 'date', format: 'date', value: '2026-03-04' },
    { ...condition(), field: '_id', format: 'objectId', value: '000000000000000000000001' },
  ];
  const typed = buildQuery('drinks', [match], true);
  assert.equal(typed.find, undefined);
  assert.match(typed.parts[0].text, /EJSON.deserialize/);
  assert.deepEqual(typed.pipeline, [
    {
      $match: {
        $and: [
          { date: { $eq: { $date: '2026-03-04T00:00:00.000Z' } } },
          { _id: { $eq: { $oid: '000000000000000000000001' } } },
        ],
      },
    },
  ]);
});

test('incomplete filters and nested writes cannot run, disabled steps are omitted', () => {
  const raw = stage('raw');
  assert.ok(raw.kind === 'raw');
  raw.text =
    '{"$facet":{"branch":[{"$unionWith":{"coll":"more","pipeline":[{"$merge":"dest"}]}}]}}';
  assert.equal(buildQuery('test', [raw], true).errors.get(raw.id), 'write');
  raw.enabled = false;
  assert.deepEqual(buildQuery('test', [raw, stage('count')], true).pipeline, [{ $count: 'total' }]);
  assert.equal(buildQuery('test', [raw], true).errors.get('query'), 'empty');
  const match = stage('match');
  assert.ok(match.kind === 'match');
  for (const rule of [
    { ...condition(), field: '$operator', value: 'x' },
    { ...condition(), field: 'name', op: '$in', value: '1' },
    { ...condition(), field: 'n', format: 'number', value: '9007199254740993' },
    { ...condition(), field: '_id', format: 'objectId', value: '123' },
    { ...condition(), field: 'day', format: 'date', value: '2026-02-31' },
    group(),
  ] as const) {
    match.filter.children = [rule];
    assert.ok(buildQuery('test', [match], true).errors.has(match.id));
  }
  assert.ok(buildQuery('test', initialQuery('{"bad":'), true).errors.size);
  assert.equal(
    buildQuery(
      'test',
      Array.from({ length: 101 }, () => stage('limit')),
      true
    ).errors.get('query'),
    'tooMany'
  );
});
