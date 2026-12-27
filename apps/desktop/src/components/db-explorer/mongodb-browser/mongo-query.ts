import { z } from 'zod';
import type {
  MongoDocumentSnapshot,
  MongoFindOptions,
} from '../../../../electron/db-explorer/adapters/mongodb-adapter-types';
import {
  MAX_PIPELINE_STAGES,
  type MongoPipelineStage,
} from '../../../../electron/db-explorer/mongo-pipeline';
import { mongoPipelineWrites } from '../../../../electron/db-explorer/read-only-guard';

export const operators = [
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$exists',
  '$type',
  '$regex',
  '$all',
  '$size',
  '$elemMatch',
  '$mod',
  '$bitsAllSet',
  '$bitsAnySet',
  '$bitsAllClear',
  '$bitsAnyClear',
  '$geoWithin',
  '$geoIntersects',
  '$near',
  '$nearSphere',
  '$text',
  '$expr',
  '$jsonSchema',
  '$where',
  '$comment',
] as const;
export const formats = [
  'auto',
  'string',
  'number',
  'boolean',
  'null',
  'date',
  'objectId',
  'json',
] as const;
export const joins = ['$and', '$or', '$nor', '$elemMatch'] as const;
export const accumulators = [
  'count',
  '$sum',
  '$avg',
  '$min',
  '$max',
  '$first',
  '$last',
  '$push',
  '$addToSet',
] as const;
export const kinds = [
  'match',
  'sort',
  'skip',
  'limit',
  'project',
  'lookup',
  'unwind',
  'group',
  'count',
  'unionWith',
  'raw',
] as const;
export type Kind = (typeof kinds)[number];
type Operator = (typeof operators)[number];
type Format = (typeof formats)[number];

// Drafts may be incomplete. Validate the editor structure here and the query in buildQuery.
const id = z.uuid();
const conditionSchema = z.object({
  id,
  kind: z.literal('condition'),
  field: z.string(),
  op: z.enum(operators),
  format: z.enum(formats),
  value: z.string(),
  negate: z.boolean(),
  flags: z.string(),
});
const groupSchema = z.object({
  id,
  kind: z.literal('group'),
  join: z.enum(joins),
  field: z.string(),
  get children(): z.ZodArray<typeof filterSchema> {
    return z.array(filterSchema);
  },
});
const filterSchema = z.discriminatedUnion('kind', [
  conditionSchema,
  groupSchema,
  z.object({ id, kind: z.literal('json'), text: z.string() }),
]);
const sortKey = z.object({ id, field: z.string(), direction: z.literal([1, -1]) });
const metric = z.object({ id, name: z.string(), op: z.enum(accumulators), field: z.string() });
const base = { id, enabled: z.boolean() };
const simpleStageSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('match'), filter: groupSchema }),
  z.object({ ...base, kind: z.literal('sort'), fields: z.array(sortKey).min(1).max(32) }),
  z.object({ ...base, kind: z.literal(['skip', 'limit']), amount: z.string() }),
  z.object({ ...base, kind: z.literal('project'), fields: z.string(), exclude: z.boolean() }),
  z.object({ ...base, kind: z.literal('unwind'), field: z.string(), keep: z.boolean() }),
  z.object({ ...base, kind: z.literal('group'), field: z.string(), metrics: z.array(metric) }),
  z.object({ ...base, kind: z.literal('count'), name: z.string() }),
  z.object({ ...base, kind: z.literal('raw'), text: z.string() }),
]);
const lookup = z.object({
  ...base,
  kind: z.literal('lookup'),
  from: z.string(),
  local: z.string(),
  foreign: z.string(),
  alias: z.string(),
});
const union = z.object({ ...base, kind: z.literal('unionWith'), from: z.string() });
export type Stage =
  | z.infer<typeof simpleStageSchema>
  | ((z.infer<typeof lookup> | z.infer<typeof union>) & { pipeline: Stage[] });
const pipeline = z.array(z.lazy((): z.ZodType<Stage> => stageSchema));
const stageSchema: z.ZodType<Stage> = z.discriminatedUnion('kind', [
  ...simpleStageSchema.options,
  lookup.extend({ pipeline }),
  union.extend({ pipeline }),
]);
export const queryDraftSchema = z.object({ stages: z.array(stageSchema), preferFind: z.boolean() });
export type QueryDraft = z.infer<typeof queryDraftSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type FilterGroup = z.infer<typeof groupSchema>;
export type Filter = z.infer<typeof filterSchema>;

export function condition(): Condition {
  return {
    id: crypto.randomUUID(),
    kind: 'condition',
    field: '',
    op: '$eq',
    format: 'auto',
    value: '',
    negate: false,
    flags: '',
  };
}
export function group(): FilterGroup {
  return { id: crypto.randomUUID(), kind: 'group', join: '$and', field: '', children: [] };
}
export function stage(kind: Kind): Stage {
  const base = { id: crypto.randomUUID(), enabled: true };
  switch (kind) {
    case 'match':
      return { ...base, kind, filter: group() };
    case 'sort':
      return { ...base, kind, fields: [{ id: crypto.randomUUID(), field: '_id', direction: 1 }] };
    case 'skip':
    case 'limit':
      return { ...base, kind, amount: kind === 'limit' ? '50' : '0' };
    case 'project':
      return { ...base, kind, fields: '', exclude: false };
    case 'lookup':
      return { ...base, kind, from: '', local: '', foreign: '_id', alias: '', pipeline: [] };
    case 'unionWith':
      return { ...base, kind, from: '', pipeline: [] };
    case 'unwind':
      return { ...base, kind, field: '', keep: false };
    case 'group':
      return {
        ...base,
        kind,
        field: '',
        metrics: [{ id: crypto.randomUUID(), name: 'total', op: 'count', field: '' }],
      };
    case 'count':
      return { ...base, kind, name: 'total' };
    case 'raw':
      return { ...base, kind, text: '' };
  }
}
export function initialQuery(filterJson: string): Stage[] {
  const match = stage('match');
  if (match.kind === 'match' && filterJson.trim() && !/^\{\s*\}$/.test(filterJson.trim())) {
    match.filter.children.push({ id: crypto.randomUUID(), kind: 'json', text: filterJson });
  }
  return [match, stage('sort'), stage('limit')];
}

export function fieldSuggestions(documents: MongoDocumentSnapshot[]) {
  const fields = new Set(['_id']);
  function visit(value: unknown, prefix: string, depth: number) {
    if (!value || typeof value !== 'object' || depth > 5 || fields.size >= 250) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 3)) visit(item, prefix, depth + 1);
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (fields.size >= 250) break;
        const path = prefix ? prefix + '.' + key : key;
        fields.add(path);
        visit(child, path, depth + 1);
      }
    }
  }
  // Suggestions come from the already loaded page, never a separate collection scan.
  for (const doc of documents.slice(0, 20)) {
    for (const key of doc.fieldNames.slice(0, 100)) fields.add(key);
    if (doc.json.length < 65536) visit(JSON.parse(doc.json), '', 0);
    if (fields.size >= 250) break;
  }
  return [...fields];
}

type Doc = Record<string, unknown>;
export function isDocument(value: unknown): value is Doc {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
class InvalidQuery extends Error {}
function invalid(key: string): never {
  throw new InvalidQuery(key);
}
function path(text: string) {
  const key = text.trim();
  if (
    key.includes('\0') ||
    key.split('.').some((p) => !p || p.startsWith('$') || p === '__proto__')
  )
    invalid('field');
  return key;
}
function outputName(text: string) {
  if (text.includes('.')) invalid('name');
  return path(text);
}
function number(text: string) {
  const value = Number(text);
  if (
    !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text.trim()) ||
    !Number.isFinite(value) ||
    (Number.isInteger(value) && !Number.isSafeInteger(value))
  )
    invalid('number');
  return value;
}
function integer(text: string, min: number) {
  const n = number(text);
  if (!Number.isSafeInteger(n) || n < min) invalid(min ? 'limit' : 'integer');
  return n;
}
function json(text: string): unknown {
  try {
    return JSON.parse(text, (key, value: unknown) => {
      if (key === '__proto__') invalid('field');
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      )
        invalid('number');
      return value;
    });
  } catch (error) {
    if (error instanceof InvalidQuery) throw error;
    invalid('json');
  }
}
function object(text: string) {
  const data = json(text);
  if (!isDocument(data)) invalid('object');
  return data;
}

export const globalOperators = new Set<Operator>([
  '$text',
  '$expr',
  '$jsonSchema',
  '$where',
  '$comment',
]);
export const listOperators = new Set<Operator>(['$in', '$nin', '$all', '$mod']);
export function operandFormat(op: Operator): Format | undefined {
  if (
    listOperators.has(op) ||
    op.startsWith('$bits') ||
    op.startsWith('$geo') ||
    op.startsWith('$near') ||
    ['$expr', '$jsonSchema', '$elemMatch'].includes(op)
  )
    return 'json';
  if (op === '$regex' || op === '$text' || op === '$where' || op === '$comment') return 'string';
  if (op === '$exists') return 'boolean';
  if (op === '$size') return 'number';
  if (op === '$type') return 'auto';
  return undefined;
}
function operand({ op, format, value }: Condition): unknown {
  const text = value.trim();
  const type = operandFormat(op) ?? format;
  if (type === 'null') return null;
  if (type === 'string' && !operandFormat(op)) return value;
  if (!text) invalid('value');
  if (op === '$size') return integer(text, 0);
  if (listOperators.has(op)) {
    const values = json(text);
    if (!Array.isArray(values)) invalid('array');
    if (
      op === '$mod' &&
      (values.length !== 2 || !values.every((v) => typeof v === 'number') || values[0] === 0)
    )
      invalid('mod');
    return values;
  }
  switch (type) {
    case 'string':
      return value;
    case 'number':
      return number(text);
    case 'boolean':
      if (text !== 'true' && text !== 'false') invalid('boolean');
      return text === 'true';
    case 'json':
      return json(text);
    case 'objectId':
      if (!/^[a-f\d]{24}$/i.test(text)) invalid('objectId');
      return { $oid: text };
    case 'date': {
      const ms = Date.parse(text);
      if (
        !/^\d{4}-\d\d-\d\d(?:T.*(?:Z|[+-]\d\d:\d\d))?$/.test(text) ||
        !Number.isFinite(ms) ||
        new Date(text.slice(0, 10)).toISOString().slice(0, 10) !== text.slice(0, 10)
      )
        invalid('date');
      return { $date: new Date(ms).toISOString() };
    }
    case 'auto':
      if (/^(?:true|false|null)$|^[[{"]/.test(text)) return json(text);
      return /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) ? number(text) : value;
  }
}
function predicate(filter: Filter, root = false): Doc {
  if (filter.kind === 'json') return object(filter.text);
  if (filter.kind === 'group') {
    const parts = filter.children.map((item) => predicate(item));
    if (!parts.length) {
      if (root && filter.join === '$and') return {};
      invalid('group');
    }
    const and = parts.length === 1 ? parts[0] : { $and: parts };
    if (filter.join === '$elemMatch') return { [path(filter.field)]: { $elemMatch: and } };
    return filter.join === '$and' ? and : { [filter.join]: parts };
  }
  const { op, flags, negate } = filter;
  const value = operand(filter);
  if (globalOperators.has(op)) return { [op]: op === '$text' ? { $search: value } : value };
  const expression: Doc = { [op]: value };
  if (op === '$regex' && flags) {
    if (!/^[imsxu]+$/.test(flags)) invalid('flags');
    expression.$options = flags;
  }
  return { [path(filter.field)]: negate ? { $not: expression } : expression };
}

function compileStage(s: Stage): MongoPipelineStage {
  switch (s.kind) {
    case 'match':
      return { $match: predicate(s.filter, true) };
    case 'sort': {
      const keys = s.fields.map((f) => path(f.field));
      if (new Set(keys).size !== keys.length || keys.length > 32) invalid('sort');
      return { $sort: Object.fromEntries(s.fields.map((f, i) => [keys[i], f.direction])) };
    }
    case 'skip':
      return { $skip: integer(s.amount, 0) };
    case 'limit':
      return { $limit: integer(s.amount, 1) };
    case 'project':
      return {
        $project: Object.fromEntries(s.fields.split(',').map((f) => [path(f), s.exclude ? 0 : 1])),
      };
    case 'lookup':
    case 'unionWith': {
      if (!s.from) invalid('collection');
      const pipeline = s.pipeline.filter((child) => child.enabled).map(compileStage);
      if (pipeline.length > MAX_PIPELINE_STAGES) invalid('tooMany');
      if (s.kind === 'unionWith') return { $unionWith: { coll: s.from, pipeline } };
      return {
        $lookup: {
          from: s.from,
          localField: path(s.local),
          foreignField: path(s.foreign),
          as: path(s.alias),
          ...(pipeline.length ? { pipeline } : {}),
        },
      };
    }
    case 'unwind':
      return { $unwind: { path: '$' + path(s.field), preserveNullAndEmptyArrays: s.keep } };
    case 'group': {
      const doc: Doc = { _id: s.field.trim() ? '$' + path(s.field) : null };
      for (const m of s.metrics) {
        const name = outputName(m.name);
        if (Object.prototype.hasOwnProperty.call(doc, name)) invalid('duplicate');
        doc[name] = m.op === 'count' ? { $sum: 1 } : { [m.op]: '$' + path(m.field) };
      }
      return { $group: doc };
    }
    case 'count':
      return { $count: outputName(s.name) };
    case 'raw': {
      const data = object(s.text);
      const keys = Object.keys(data);
      if (keys.length !== 1 || !keys[0].startsWith('$')) invalid('stage');
      return data;
    }
  }
}

type Part = { id: string; text: string };
export type QueryPlan = {
  parts: Part[];
  errors: Map<string, string>;
  pipeline: MongoPipelineStage[];
  find?: MongoFindOptions;
};

// find sorts before skipping and limiting regardless of call order. Never reorder a pipeline.
function findOptions(
  stages: Stage[],
  pipeline: MongoPipelineStage[],
  errors: Map<string, string>
): MongoFindOptions | undefined {
  const options: MongoFindOptions = {};
  let last = -1;
  for (const [i, s] of stages.entries()) {
    const pos = ['match', 'sort', 'skip', 'limit'].indexOf(s.kind);
    if (pos <= last) return;
    last = pos;
    if (errors.has(s.id)) continue;
    switch (s.kind) {
      case 'match': {
        const filter = pipeline[i].$match;
        if (!isDocument(filter)) return;
        options.filter = filter;
        break;
      }
      case 'sort':
        options.sort = Object.fromEntries(s.fields.map((f) => [path(f.field), f.direction]));
        break;
      case 'skip':
        options.skip = Number(pipeline[i].$skip);
        break;
      case 'limit':
        options.limit = Number(pipeline[i].$limit);
        break;
    }
  }
  return options;
}

// Keep short predicates together even inside a large pipeline.
function format(value: unknown, indent = ''): string {
  if (!Array.isArray(value) && !isDocument(value)) return JSON.stringify(value);
  const array = Array.isArray(value);
  const [open, close] = array ? ['[', ']'] : ['{', '}'];
  const next = indent + '  ';
  const entries = Object.entries(value).map(
    ([key, child]) => (array ? '' : JSON.stringify(key) + ': ') + format(child, next)
  );
  if (!entries.length) return open + close;
  const line = open + ' ' + entries.join(', ') + ' ' + close;
  if (line.length + indent.length <= 62 && !line.includes('\n')) return line;
  return open + '\n' + next + entries.join(',\n' + next) + '\n' + indent + close;
}
export function buildQuery(collection: string, stages: Stage[], preferFind: boolean): QueryPlan {
  const enabled = stages.filter((s) => s.enabled);
  const errors = new Map<string, string>();
  const pipeline = enabled.map((s) => {
    try {
      const value = compileStage(s);
      if (mongoPipelineWrites([value])) invalid('write');
      return value;
    } catch (error) {
      if (!(error instanceof InvalidQuery)) throw error;
      errors.set(s.id, error.message);
      return {};
    }
  });
  if (!enabled.length) errors.set('query', 'empty');
  if (enabled.length > MAX_PIPELINE_STAGES) errors.set('query', 'tooMany');
  const source = `db.getCollection(${JSON.stringify(collection)})`;
  const parts: Part[] = [];
  const extended =
    /"\$(?:oid|date|numberLong|numberInt|numberDouble|numberDecimal|binary|regularExpression|timestamp|minKey|maxKey|uuid|symbol|code|dbPointer|undefined)":/.test(
      JSON.stringify(pipeline)
    );
  const find = enabled.length && !extended ? findOptions(enabled, pipeline, errors) : undefined;
  if (preferFind && find) {
    const matchId = enabled[0]?.kind === 'match' ? enabled[0].id : '';
    parts.push({
      id: matchId,
      text: `${source}.find(${errors.has(matchId) ? '/* … */' : format(find.filter ?? {})})`,
    });
    enabled.forEach((s, i) => {
      if (s.kind === 'match') return;
      const data = errors.has(s.id) ? '/* … */' : format(pipeline[i]['$' + s.kind]);
      parts.push({ id: s.id, text: `  .${s.kind}(${data})` });
    });
  } else {
    parts.push({
      id: '',
      text: source + '.aggregate(' + (extended ? 'EJSON.deserialize(' : '') + '[',
    });
    enabled.forEach((s, i) => {
      const data = errors.has(s.id) ? '/* … */' : format(pipeline[i]);
      parts.push({
        id: s.id,
        text: '  ' + data.replace(/\n/g, '\n  ') + (i + 1 < enabled.length ? ',' : ''),
      });
    });
    parts.push({ id: '', text: extended ? ']))' : '])' });
  }
  return { parts, errors, pipeline, find };
}
