import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli, framedDamage, score, venueInput, wire } from './fixtures.js';
import { atomicNew, readWindow } from '../src/io/store.js';

test('实际文件入口能编码、预览、出件和复核原卷',async t=>{
  const p=await mkdtemp(join(tmpdir(),'cue-cli-'));
  t.after(()=>rm(p,{recursive:true,force:true}));
  const events=join(p,'events.jsonl');
  const reel=join(p,'scene.tcd');
  const room=join(p,'hall.json');
  const packet=join(p,'opening.handoff.json');
  const data=score();
  await writeFile(events,data.map(row=>JSON.stringify(row)).join('\n')+'\n');
  await writeFile(room,JSON.stringify(venueInput));
  const written=cli(['encode',events,reel]);
  assert.equal(written.frames,data.length);
  assert.deepEqual(await readFile(reel),wire(data));
  const small=cli(['inspect',reel,'--chunk','1']);
  const large=cli(['inspect',reel,'--chunk','1000']);
  assert.deepEqual(small,large);
  const preview=cli(['preview',reel,room,'opening','--at','400']);
  assert.equal(preview.onHold,true);
  assert.deepEqual(preview.sockets,[{socket:'left',level:30},{socket:'desk',level:0}]);
  const made=cli(['issue',reel,room,'opening',packet]);
  assert.equal(cli(['verify',reel,room,packet]).digest,made.digest);
  const trace=cli(['trace',reel,'opening']);
  const from=trace.rows[0].from;
  const until=trace.rows[0].until;
  const bytes=cli(['excerpt',reel,'--from',String(from),'--until',String(until)]);
  assert.equal(bytes.hex,(await readWindow(reel,from,until)).toString('hex'));
  assert.equal(cli(['issue',reel,room,'opening',packet],1).code,'exists');
  assert.equal(cli(['preview',reel,room,'opening','--at','-1'],2).code,'usage');
  assert.equal(cli(['inspect',reel,'--chunk','1','--chunk','2'],2).code,'usage');
});

test('文件交台汇总及坏卷指定节目有不同结果',async t=>{
  const p=await mkdtemp(join(tmpdir(),'cue-bundle-'));
  t.after(()=>rm(p,{recursive:true,force:true}));
  const capture=join(p,'show.tcd');
  const room=join(p,'hall.json');
  const manifest=join(p,'source.json');
  const out=join(p,'handoff.json');
  const damaged=join(p,'bad.tcd');
  await writeFile(capture,wire(score()));
  await writeFile(damaged,framedDamage(score(),2));
  await writeFile(room,JSON.stringify(venueInput));
  const declared=cli(['declare',capture,manifest]);
  assert.equal(declared.programmes,2);
  const data=cli(['bundle',capture,room,manifest,out,'finale','opening']);
  assert.deepEqual(data.programmes,['finale','opening']);
  assert.equal(cli(['verify-bundle',capture,room,out]).verified,true);
  assert.equal(cli(['verify-bundle',damaged,room,out],1).code,'bundle-reel');
  const fault=cli(['damage',damaged]);
  assert.deepEqual(fault.sections.map((r:{status:string})=>r.status),['held','clean']);
  assert.equal(cli(['issue',damaged,room,'opening',join(p,'blocked')],1).code,'handoff-blocked');
  assert.equal(cli(['issue',damaged,room,'finale',join(p,'usable')]).program,'finale');
});

test('并发输出只落一份完整资料',async t=>{
  const p=await mkdtemp(join(tmpdir(),'cue-write-'));
  t.after(()=>rm(p,{recursive:true,force:true}));
  const target=join(p,'handoff.json');
  const options=[JSON.stringify({id:'a',note:'甲'.repeat(1300)}),JSON.stringify({id:'b',note:'乙'.repeat(1500)})];
  const results=await Promise.allSettled(options.map(row=>atomicNew(target,row)));
  const good=results.findIndex(r=>r.status==='fulfilled');
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(await readFile(target,'utf8'),options[good]);
  const bad=results[1-good]!;
  if (bad.status!=='rejected') assert.fail('第二个写入应被拒绝');
  assert.equal(bad.reason.code,'exists');
  assert.deepEqual(await readdir(p),['handoff.json']);
});

test('无效文本行都不会创建部分采集件',async t=>{
  const p=await mkdtemp(join(tmpdir(),'cue-no-partial-'));
  t.after(()=>rm(p,{recursive:true,force:true}));
  const input=join(p,'rows.jsonl');
  const out=join(p,'lost.tcd');
  const first=JSON.stringify(score()[0]);
  await writeFile(input,first+'\n{"bad":true}\n');
  const rejected=cli(['encode',input,out],1);
  assert.equal(rejected.code,'event-row');
  assert.match(rejected.message,/2/);
  assert.deepEqual(await readdir(p),['rows.jsonl']);
});
