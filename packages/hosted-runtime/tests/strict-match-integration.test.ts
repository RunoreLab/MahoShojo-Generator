import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import { expect, test, vi } from 'vitest';
import { countStrictMatchUsage, chooseStrictOpponent, lockStrictMatch, verifyStrictMatch, finishStrictMatch } from '../src/admin/strict-match';
import type { AdminDatabase } from '../src/admin/database';
import { strictGenerationHooks } from '../src/arena-generation/strict-generation';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE data_cards(id TEXT PRIMARY KEY,user_id INTEGER,type TEXT DEFAULT 'character',
    is_public INTEGER DEFAULT 1,review_status TEXT DEFAULT 'approved',deleted_at TEXT,updated_at TEXT DEFAULT 'version-1',data TEXT);
    CREATE TABLE arena_ratings(entity_type TEXT, entity_id TEXT, queue TEXT, rating INTEGER, games INTEGER, PRIMARY KEY(entity_type,entity_id,queue));
    CREATE TABLE arena_rating_events(user_id INTEGER,queue TEXT,status TEXT,created_at TEXT,generation_id TEXT,pair_key TEXT);
    CREATE TABLE battle_report_generations(id TEXT PRIMARY KEY);
    INSERT INTO data_cards(id,user_id,data) VALUES ('a',1,'{"name":"Alice"}'),('b',2,'{"name":"Bob"}'),('c',1,'{"name":"Same owner"}');`);
  sql.exec(readFileSync(new URL('../../../drizzle/0023_strict_match_pool.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('../../../drizzle/0024_strict_match_request_identity.sql',import.meta.url),'utf8'));
  sql.exec("DELETE FROM arena_strict_match_pool WHERE entity_type='preset'");
  const db = {
    prepare(query: string) {
      const statement = sql.prepare(query);
      let args: (string|number|null)[] = [];
      return {
        bind(...params: typeof args) { args = params; return this; },
        first() { return Promise.resolve(statement.get(...args) ?? null); },
        all() { return {success:true,results:statement.all(...args)}; },
      };
    },
    async batch(statements: {all():unknown}[]) {
      sql.exec('BEGIN');
      try { const rows = statements.map(s => s.all()); sql.exec('COMMIT'); return rows; }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
    },
  } as unknown as AdminDatabase;
  return { db,sql };
}
const input = {userId:1, generationId:'first', generationRequestId:'request-1', payloadHash:'hash-1', cardId:'a'};

test('one authoritative pair per generation, replay without debit, order enforced, cooldown survives failure',async () => {
  const {db,sql} = fixture();
  const match = await lockStrictMatch(db,input);
  expect(match.opponent.entityId).toBe('b');
  await expect(lockStrictMatch(db,input)).rejects.toThrow('STRICT_MATCH_ACTIVE');
  expect(sql.prepare('select count(*) n from arena_strict_matches').get()?.n).toBe(1);
  const entities = [{entityId:'a',entityType:'data_card' as const},match.opponent];
  if (match.flip) entities.reverse();
  expect(await verifyStrictMatch(db,1,'first',entities)).toBe(true);
  expect(await verifyStrictMatch(db,1,'first',entities.reverse())).toBe(false);
  await expect(lockStrictMatch(db,{...input,generationId:'other'})).rejects.toThrow('STRICT_MATCH_ACTIVE');
  await finishStrictMatch(db,'first',input);
  await expect(lockStrictMatch(db,{...input,generationId:'other'})).rejects.toThrow('STRICT_MATCH_NO_OPPONENT');
  sql.close();
});

test('a finished match cannot be restarted by reusing its generation id', async () => {
  const { db, sql } = fixture();
  try {
    await lockStrictMatch(db, input);
    await finishStrictMatch(db, input.generationId, input);

    await expect(lockStrictMatch(db, input)).rejects.toThrow('STRICT_MATCH_ALREADY_FINISHED');
    const hooks = strictGenerationHooks({ getD1Client: () => db as never });
    const retry = await hooks.matchStrict({
      generationId: input.generationId, generationRequestId: input.generationRequestId, payloadHash: input.payloadHash, actorKey: 'user:1',
      payload: { combatants: [{ sourceDataCardId: 'a' }], __arenaServerContextV1: {} },
    });
    expect(retry).toBeInstanceOf(Response);
    expect(retry?.status).toBe(409);
    expect(await retry?.json()).toMatchObject({ code: 'STRICT_MATCH_ALREADY_FINISHED' });
    expect(sql.prepare('SELECT generation_id,status FROM arena_strict_matches').all()).toEqual([
      { generation_id: 'first', status: 'finished' },
    ]);
  } finally {
    sql.close();
  }
});

test('a mismatched request identity cannot finish a locked match', async () => {
  const { db, sql } = fixture();
  try {
    await lockStrictMatch(db, input);
    expect(await finishStrictMatch(db, input.generationId, { ...input, payloadHash: 'different' })).toBe(false);
    expect(sql.prepare('SELECT status FROM arena_strict_matches WHERE generation_id=?').get(input.generationId)).toEqual({ status: 'locked' });
    expect(await finishStrictMatch(db, input.generationId, input)).toBe(true);
  } finally { sql.close(); }
});

test('a late lock cannot charge a generation that already has durable terminal evidence', async () => {
  const { db, sql } = fixture();
  try {
    sql.prepare('INSERT INTO battle_report_generations(id) VALUES(?)').run(input.generationId);
    await expect(lockStrictMatch(db, input)).rejects.toThrow('STRICT_MATCH_LOCK_CONFLICT');
    expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(0);
  } finally { sql.close(); }
});

test('a changed UTC date between candidate read and insertion fails closed', async () => {
  const { db, sql } = fixture();
  try {
    // SQLite uses its own real UTC clock. Move the application clock to the
    // preceding day to reproduce the cross-midnight pre-read/insert boundary.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() - 24 * 60 * 60 * 1000));
    await expect(lockStrictMatch(db, input)).rejects.toThrow('STRICT_MATCH_LOCK_CONFLICT');
    expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(0);
  } finally { vi.useRealTimers(); sql.close(); }
});

test.each([2, 25])('a locked match %i hours old still blocks a different match', async (hours) => {
  const { db, sql } = fixture();
  try {
    await lockStrictMatch(db, input);
    sql.prepare('UPDATE arena_strict_matches SET created_at=? WHERE generation_id=?')
      .run(new Date(Date.now() - hours * 60 * 60 * 1000).toISOString(), input.generationId);
    // This newly available opponent ensures that pair cooldown cannot mask an
    // accidental second match when the earlier lock is incorrectly ignored.
    sql.prepare('INSERT INTO data_cards(id,user_id,data) VALUES(?,?,?)')
      .run('d', 3, '{"name":"Dan"}');

    await expect(lockStrictMatch(db, { ...input, generationId: 'later' })).rejects.toThrow('STRICT_MATCH_ACTIVE');
    expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(1);
  } finally {
    sql.close();
  }
});

test('another account can start while the first account has a locked match', async () => {
  const { db, sql } = fixture();
  try {
    await lockStrictMatch(db, input);
    const other = await lockStrictMatch(db, { ...input, userId: 2, generationId: 'other-user', cardId: 'b' });
    expect(other.opponent.entityType).toBe('data_card');
    expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(2);
  } finally {
    sql.close();
  }
});

test('cleanup removes old finished matches without deleting a long-lived lock', async () => {
  const { db, sql } = fixture();
  try {
    sql.prepare('INSERT INTO data_cards(id,user_id,data) VALUES(?,?,?)').run('d', 3, '{"name":"Dan"}');
    await lockStrictMatch(db, input);
    await lockStrictMatch(db, { ...input, userId: 3, generationId: 'old-finished', cardId: 'd' });
    await finishStrictMatch(db, 'old-finished', { ...input, userId: 3 });
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    sql.prepare('UPDATE arena_strict_matches SET created_at=? WHERE generation_id IN (?,?)')
      .run(old, 'first', 'old-finished');

    await lockStrictMatch(db, { ...input, userId: 2, generationId: 'other-user', cardId: 'b' });
    await finishStrictMatch(db, 'other-user', { ...input, userId: 2 });
    expect(sql.prepare('SELECT generation_id,status FROM arena_strict_matches ORDER BY generation_id').all()).toEqual([
      { generation_id: 'first', status: 'locked' },
      { generation_id: 'other-user', status: 'finished' },
    ]);
    await expect(lockStrictMatch(db, { ...input, generationId: 'later' })).rejects.toThrow('STRICT_MATCH_ACTIVE');
  } finally {
    sql.close();
  }
});

test('two concurrent requests by one account lock at most one match', async () => {
  const { db, sql } = fixture();
  try {
    let initialReads = 0;
    let releaseBoth!: () => void;
    const bothRead = new Promise<void>(resolve => { releaseBoth = resolve; });
    const racingDb: AdminDatabase = {
      prepare: query => db.prepare(query),
      batch: async statements => {
        const result = await db.batch(statements);
        if (initialReads < 2) {
          initialReads += 1;
          if (initialReads === 2) releaseBoth();
          await bothRead;
        }
        return result;
      },
    };

    // Force both contenders to complete their initial read before either can
    // sample or insert; the SQLite fixture executes each batch as a transaction.
    const results = await Promise.allSettled(['race-a', 'race-b'].map(generationId =>
      lockStrictMatch(racingDb, { ...input, generationId })));
    expect(initialReads).toBe(2);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(sql.prepare("SELECT count(*) n FROM arena_strict_matches WHERE user_id=1 AND status='locked'").get()?.n).toBe(1);
  } finally {
    sql.close();
  }
});

test('a late settlement counts only on the UTC day of the lock', async () => {
  const { db, sql } = fixture();
  await lockStrictMatch(db, input);
  sql.exec(`UPDATE arena_strict_matches SET created_at='2026-12-14T23:59:59.000Z';
    INSERT INTO arena_rating_events VALUES(1,'strict','applied','2026-12-15T00:01:00.000Z','first','pair')`);
  expect(await countStrictMatchUsage(db, 1, '2026-12-15T00:00:00.000Z')).toBe(0);
  expect(await countStrictMatchUsage(db, 1, '2026-12-14T00:00:00.000Z')).toBe(1);
  sql.close();
});

test('two racing requests at 19 legacy games consume exactly the last chance',async () => {
  const {db,sql} = fixture();
  for(let i=0;i<19;i++) sql.prepare("insert into arena_rating_events values(1,'strict','applied',?,?,?)").run(new Date().toISOString(),'old'+i,'pair'+i);
  const results = await Promise.allSettled(['x','y'].map(generationId=>lockStrictMatch(db,{...input,generationId})));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(sql.prepare('select count(*) n from arena_strict_matches').get()?.n).toBe(1);
  await expect(lockStrictMatch(db,input)).rejects.toThrow('STRICT_MATCH_DAILY_LIMIT');
  sql.close();
});

test('server rebuilds both bodies, binds in prompt order and ignores injected combatant data',async () => {
  const {db,sql}=fixture();
  const hooks = strictGenerationHooks({getD1Client:()=>db as never});
  const payload = {combatants:[{sourceDataCardId:'a',data:{name:'Forged'}}],__arenaServerContextV1:{}};
  expect(await hooks.matchStrict({generationId:'first',generationRequestId:input.generationRequestId,payloadHash:input.payloadHash,actorKey:'user:1',payload})).toBeNull();
  expect(payload.combatants.map(c=>c.data.name).sort()).toEqual(['Alice','Bob']);
  expect(payload.__arenaServerContextV1).toMatchObject({strictRandomMatch:true,ratingEntityBinding:{status:'bound'}});
  sql.close();
});

test('40 percent near-zero split and 200 point avoidance boundary',()=>{
  const row={entityType:'data_card' as const,entityId:'one',owner:1,rating:1000,games:10,pairKey:'p',diff:0,recent:true};
  const other={...row,entityId:'two',recent:false};
  expect(chooseStrictOpponent([row,{...other,games:0}],()=>.399).entityId).toBe('two');
  expect(chooseStrictOpponent([row,{...other,games:0}],()=>.4).entityId).toBe('one');
  expect(chooseStrictOpponent([row,{...other,diff:200}],()=>0).entityId).toBe('two');
  expect(chooseStrictOpponent([row,{...other,diff:201}],()=>0).entityId).toBe('one');
});

test('real Node preflight never draws; only the reserved request builds a prompt from both authoritative cards',async () => {
  const {db,sql}=fixture();
  const { createNodeArenaGenerationExecutor } = await import('../src/arena-generation/node-executor');
  const executor = createNodeArenaGenerationExecutor({
    env:{}, getD1Client:()=>db as never, strictPreset:()=>null,
    signatureService:{generateSignature:async ()=>'valid',verifySignature:async()=>false},
    readSeasonContext:async()=>({authorityAvailable:true,seasonId:null,mode:'classic',storyGuidance:'',
      scenarioPresetFilename:null,questionnaireLoreAllowed:false,questionnaireLorePresetIds:[]}),
    enforceSafety:async()=>null, finalizer:async()=>({resultRef:null,ranking:null}),
    generateWithStreamAI:async()=>{throw new Error('no provider expected')},
  });
  const request=new Request('https://example.test/api/arena/generate-stream',{headers:{'cf-connecting-ip':'192.0.2.8'}});
  const input={request,actorKey:'user:1',generationRequestId:'synthetic-request-1',payload:{
    mode:'classic',language:'zh-CN',readArenaHistory:false,readCurrentState:false,readNarrativeHistory:false,
    strictRandomMatch:true,combatants:[{sourceDataCardId:'a',isPreset:false,data:{name:'forged'}}],
  }};
  const reject=await executor.preflight!({...input,payload:{...input.payload,combatants:[...input.payload.combatants,{sourceDataCardId:'b'}]}});
  expect(reject).toBeInstanceOf(Response);
  const ready=await executor.preflight!(input);
  if (!('materializationPayload' in ready)) throw new Error(ready instanceof Response ? await ready.text() : 'rejected');
  expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(0);
  const prepared=await executor.materialize!({...input,payload:ready.materializationPayload,
    reservedGenerationId:'reserved',reservationPayloadHash:'hash-1',preparationSeed:'1'.repeat(64),preparationVersion:executor.materializationVersion!});
  if(!('executionPayload' in prepared))throw new Error(prepared instanceof Response?await prepared.text():'rejected');
  expect(prepared.executionPayload.combatants).toHaveLength(2);
  expect(JSON.stringify(prepared.executionPayload)).not.toContain('forged');
  expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(1);
  sql.close();
});
