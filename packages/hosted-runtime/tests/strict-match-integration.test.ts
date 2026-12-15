import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import { expect, test } from 'vitest';
import { countStrictMatchUsage, chooseStrictOpponent, lockStrictMatch, verifyStrictMatch, finishStrictMatch } from '../src/admin/strict-match';
import type { AdminDatabase } from '../src/admin/database';
import { strictGenerationHooks } from '../src/arena-generation/strict-generation';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE data_cards(id TEXT PRIMARY KEY,user_id INTEGER,type TEXT DEFAULT 'character',
    is_public INTEGER DEFAULT 1,review_status TEXT DEFAULT 'approved',deleted_at TEXT,updated_at TEXT DEFAULT 'version-1',data TEXT);
    CREATE TABLE arena_ratings(entity_type TEXT, entity_id TEXT, queue TEXT, rating INTEGER, games INTEGER, PRIMARY KEY(entity_type,entity_id,queue));
    CREATE TABLE arena_rating_events(user_id INTEGER,queue TEXT,status TEXT,created_at TEXT,generation_id TEXT,pair_key TEXT);
    INSERT INTO data_cards(id,user_id,data) VALUES ('a',1,'{"name":"Alice"}'),('b',2,'{"name":"Bob"}'),('c',1,'{"name":"Same owner"}');`);
  sql.exec(readFileSync(new URL('../../../drizzle/0023_strict_match_pool.sql',import.meta.url),'utf8'));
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
const input = {userId:1, generationId:'first',cardId:'a'};

test('one authoritative pair per generation, replay without debit, order enforced, cooldown survives failure',async () => {
  const {db,sql} = fixture();
  const match = await lockStrictMatch(db,input);
  expect(match.opponent.entityId).toBe('b');
  expect(await lockStrictMatch(db,input)).toEqual(match);
  expect(sql.prepare('select count(*) n from arena_strict_matches').get()?.n).toBe(1);
  const entities = [{entityId:'a',entityType:'data_card' as const},match.opponent];
  if (match.flip) entities.reverse();
  expect(await verifyStrictMatch(db,1,'first',entities)).toBe(true);
  expect(await verifyStrictMatch(db,1,'first',entities.reverse())).toBe(false);
  await expect(lockStrictMatch(db,{...input,generationId:'other'})).rejects.toThrow('STRICT_MATCH_ACTIVE');
  await finishStrictMatch(db,'first');
  await expect(lockStrictMatch(db,{...input,generationId:'other'})).rejects.toThrow('STRICT_MATCH_NO_OPPONENT');
  sql.close();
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
  expect(await hooks.matchStrict({generationId:'first',actorKey:'user:1',payload})).toBeNull();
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
    reservedGenerationId:'reserved',preparationSeed:'1'.repeat(64),preparationVersion:executor.materializationVersion!});
  if(!('executionPayload' in prepared))throw new Error(prepared instanceof Response?await prepared.text():'rejected');
  expect(prepared.executionPayload.combatants).toHaveLength(2);
  expect(JSON.stringify(prepared.executionPayload)).not.toContain('forged');
  expect(sql.prepare('SELECT count(*) n FROM arena_strict_matches').get()?.n).toBe(1);
  sql.close();
});
