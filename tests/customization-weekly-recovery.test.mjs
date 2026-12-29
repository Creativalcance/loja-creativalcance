import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const NOW = '2026-12-11T12:00:00.000Z';
const SUPPLIER = 'supplier-test';
const DATASET = 'customizationOptionsJob';

function load(file, imports = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, console, Date, Error, Number, ...globals,
    require: name => {
      assert.ok(name in imports, `Unexpected import ${name}`);
      return imports[name];
    },
  });
  return exports;
}

const progress = load('src/lib/stricker/customization-job-progress.ts');
function job(overrides = {}) {
  return {
    id: 'failed-old', supplier_id: SUPPLIER, dataset_name: DATASET, language: 'PT', status: 'failed',
    created_at: '2026-10-02T10:00:00.000Z', finished_at: '2026-10-04T11:00:00.000Z',
    errors: ['statement timeout'],
    raw_payload: {
      ...progress.initialCustomizationProgress(), stage: 'options', offset: 875, cursor: 'old-cursor',
      sourceCapturedAt: '2026-10-02T10:00:00.000Z', attempts: 3,
      nextRunAt: '2026-10-04T11:10:00.000Z', catalogSignature: 'old-signature',
    },
    ...overrides,
  };
}

function harness(initial = [], now = NOW) {
  const state = { rows: structuredClone(initial), reads: 0, inserts: [], updates: [] };
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return Date.parse(now); }
  }
  const client = {
    from(table) {
      assert.equal(table, 'supplier_dataset_imports');
      const filters = []; let insert; let update; let descending = false; let count = Infinity;
      const result = () => {
        if (insert) {
          const row = { ...structuredClone(insert), id: `new-${state.inserts.length + 1}`, created_at: now, finished_at: null };
          state.inserts.push(structuredClone(row)); state.rows.push(row);
          return { data: row, error: null };
        }
        const selected = state.rows.filter(row => filters.every(filter => filter(row)))
          .sort((a, b) => (Date.parse(a.created_at) - Date.parse(b.created_at)) * (descending ? -1 : 1)).slice(0, count);
        if (update) {
          for (const row of selected) Object.assign(row, structuredClone(update));
          state.updates.push({ ids: selected.map(row => row.id), patch: structuredClone(update) });
        } else state.reads++;
        return { data: selected[0] ?? null, error: null };
      };
      const query = {
        select() { return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        in(key, values) { filters.push(row => values.includes(row[key])); return query; },
        order(key, options) { assert.equal(key, 'created_at'); descending = !options.ascending; return query; },
        limit(value) { count = value; return query; },
        insert(value) { insert = value; return query; },
        update(value) { update = value; return query; },
        maybeSingle: async () => result(), single: async () => result(),
      };
      return query;
    },
    rpc() { throw new Error('Enqueue must not acquire or modify integration locks.'); },
  };
  const api = load('src/lib/stricker/customization-jobs.ts', {
    'node:crypto': {}, '@/lib/supabase/admin': { createSupabaseAdminClient: () => client },
    '@/lib/stricker/auth': { getStrickerSupplierId: async () => SUPPLIER },
    '@/lib/stricker/rest/sync-customization-options': {},
    '@/lib/stricker/rest/sync-customization-options-source': {},
    './customization-job-progress': progress, './customization-fingerprint': {}, './sync-control': {},
  }, { Date: Clock });
  return { ...state, state, enqueue: api.enqueueCustomizationJob };
}

test('a failure from a previous UTC week creates a new job with a fresh source capture', async () => {
  const previous = job();
  const h = harness([previous]);
  const next = await h.enqueue('PT', true);
  assert.notEqual(next.id, previous.id);
  assert.equal(next.status, 'pending'); assert.equal(next.language, 'PT');
  assert.equal(h.inserts.length, 1); assert.equal(h.updates.length, 0);
  assert.deepEqual(next.raw_payload, structuredClone(progress.initialCustomizationProgress()));
  assert.deepEqual(next.errors, []);
  assert.deepEqual(h.state.rows.find(row => row.id === previous.id), previous, 'The failed checkpoint and its history remain untouched.');
});

test('a failure completed in the current UTC week is not retried automatically even when created earlier', async () => {
  const previous = job({ finished_at: '2026-12-09T14:00:00.000Z' });
  const h = harness([previous]);
  assert.equal((await h.enqueue('PT', true)).id, previous.id);
  assert.equal(h.inserts.length, 0); assert.equal(h.updates.length, 0);
});

test('weekly recovery retains the existing Sunday 00:00 UTC boundary', async () => {
  for (const [finished_at, shouldCreate] of [
    ['2026-12-05T23:59:59.999Z', true],
    ['2026-12-06T00:00:00.000Z', false],
    ['2026-12-06T00:30:00+01:00', true],
    ['2026-12-05T20:00:00-04:00', false],
  ]) {
    const h = harness([job({ finished_at })]); await h.enqueue('PT', true);
    assert.equal(h.inserts.length, shouldCreate ? 1 : 0, finished_at);
    assert.equal(h.updates.length, 0);
  }
});

test('legacy failures without a completion date use creation date and unknown dates do not loop', async () => {
  for (const [created_at, shouldCreate] of [
    ['2026-12-05T11:00:00.000Z', true], ['2026-12-07T11:00:00.000Z', false], ['invalid', false],
  ]) {
    const h = harness([job({ created_at, finished_at: null })]); await h.enqueue('PT', true);
    assert.equal(h.inserts.length, shouldCreate ? 1 : 0);
    assert.equal(h.updates.length, 0);
  }
});

test('pending and running work is reused before reading the latest job, including another language', async () => {
  for (const status of ['pending', 'running']) {
    const active = job({ id: 'active', language: 'EN', status, finished_at: null });
    const h = harness([active]);
    assert.equal((await h.enqueue('PT', true)).id, active.id);
    assert.equal(h.state.reads, 1);
    assert.equal(h.inserts.length, 0); assert.equal(h.updates.length, 0);
  }
});

test('success within this UTC week remains reused; an older success starts the next weekly generation', async () => {
  for (const [finished_at, shouldCreate] of [
    ['2026-12-08T11:00:00.000Z', false], ['2026-12-05T11:00:00.000Z', true],
  ]) {
    const previous = job({ status: 'success', finished_at, errors: [] });
    const h = harness([previous]); const next = await h.enqueue('PT', true);
    assert.equal(next.id === previous.id, !shouldCreate);
    assert.equal(h.inserts.length, shouldCreate ? 1 : 0); assert.equal(h.updates.length, 0);
  }
});

test('a newly failed weekly replacement is not automatically restarted on every cron call', async () => {
  const h = harness([job()]);
  const next = await h.enqueue('PT', true);
  assert.equal((await h.enqueue('PT', true)).id, next.id, 'Active replacement is reused.');
  Object.assign(next, { status: 'failed', finished_at: NOW, errors: ['another timeout'], raw_payload: { ...next.raw_payload, attempts: 3 } });
  for (let invocation = 0; invocation < 5; invocation++) assert.equal((await h.enqueue('PT', true)).id, next.id);
  assert.equal(h.inserts.length, 1); assert.equal(h.updates.length, 0);
});

test('manual retry still resumes the existing checkpoint and resets only attempts and cooldown', async () => {
  for (const finished_at of ['2026-10-04T11:00:00.000Z', '2026-12-09T14:00:00.000Z']) {
    const previous = job({ finished_at }); const h = harness([previous]);
    const resumed = await h.enqueue('PT');
    assert.equal(resumed.id, previous.id); assert.equal(resumed.status, 'pending'); assert.equal(resumed.finished_at, null);
    assert.deepEqual(resumed.errors, []);
    assert.deepEqual(resumed.raw_payload, { ...structuredClone(previous.raw_payload), attempts: 0, nextRunAt: null });
    assert.equal(h.inserts.length, 0); assert.equal(h.updates.length, 1);
  }
});
