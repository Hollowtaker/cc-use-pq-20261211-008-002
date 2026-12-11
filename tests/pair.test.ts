import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { handoff, verify } from '../src/desk/handoff.js';
import { collectReview } from '../src/desk/route.js';
import { readiness, venue } from '../src/desk/venue.js';
import { damage } from '../src/reel/forensics.js';
import { RowEncoder } from '../src/reel/rows.js';
import { pack } from '../src/reel/transport.js';
import { type CueEvent, type Intent } from '../src/score/event.js';
import { simulate } from '../src/score/timeline.js';
import { cli, framedDamage, has, lanes, read, venueInput, wire } from './fixtures.js';

function rowsOf(input:Intent[]):CueEvent[] {
  return input.map((row,index)=>({...row,sequence:index+1}));
}
function finalized(base:Intent[]):CueEvent[] {
  const first=read(wire(rowsOf(base)));
  for (const chapter of first.chapters) {
    assert.ok(chapter.programDigest,'节目须先封存才能核对');
    base.push({kind:'check',program:chapter.name,reviewer:'li',digest:chapter.programDigest});
  }
  base.push({kind:'close',operator:'zhao'});
  return rowsOf(base);
}
const open:Intent={kind:'open',show:'highland',revision:1,mode:'performance',
  lanes:lanes.map(l=>({...l}))};
const pairBody={at:100,lane:'front',level:500,fade:200};

test('两路核对一致才纳入模拟，独立提示照常，任意切分结果一致',()=>{
  const base:Intent[]=[
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody},
    {kind:'cue',program:'opening',at:150,lane:'music',level:600,fade:300},
    {kind:'pair',program:'opening',group:2,slot:'b',at:1000,lane:'music',level:300,fade:100},
    {kind:'pair',program:'opening',group:2,slot:'a',at:1000,lane:'music',level:300,fade:100},
    {kind:'hold',program:'opening',at:2000,reason:'换幕确认'},
    {kind:'release',program:'opening',at:2500},
    {kind:'end',program:'opening'},
  ];
  const events=finalized(base);
  const reports=[1,7,64,4096].map(width=>read(wire(events),width));
  for (const other of reports.slice(1)) assert.deepEqual(other,reports[0]);
  const report=reports[0]!;
  assert.equal(report.issues.length,0);
  assert.equal(report.complete,true);
  const chapter=report.chapters[0]!;
  assert.deepEqual(chapter.actions.map(a=>a.event.kind),['cue','cue','cue','hold','release']);
  assert.deepEqual(chapter.actions.map(a=>a.event.sequence),[3,5,6,8,9]);
  assert.deepEqual(chapter.pairs.map(p=>[p.group,p.state,p.adoptedAt]),
    [[1,'adopted',0],[2,'adopted',1]]);
  assert.deepEqual(chapter.pairs[0]!.waitingFor,[]);
  assert.deepEqual(chapter.pairs[0]!.sources.map(s=>[s.slot,s.event.sequence]),[['a',3],['b',4]]);
  assert.deepEqual(chapter.pairs[1]!.sources.map(s=>[s.slot,s.event.sequence]),[['a',7],['b',6]]);
  assert.equal(chapter.pairs.every(p=>p.pending.length===0),true);
  assert.equal(chapter.actions[0]!.origin.from,chapter.pairs[0]!.sources[0]!.origin.from);
  assert.deepEqual(report.pairs.map(entry=>entry.program),['opening']);
  assert.equal(report.pairs[0]!.groups.length,2);
  const lanesDef=report.show!.lanes;
  assert.deepEqual(simulate(lanesDef,chapter,250).output,
    [{lane:'front',level:382},{lane:'music',level:200}]);
  assert.deepEqual(simulate(lanesDef,chapter,1050).output.map(o=>o.level),[500,450]);
  const held=simulate(lanesDef,chapter,2100);
  assert.equal(held.onHold,true);
  assert.deepEqual(held.output.map(o=>o.level),[30,0]);
  assert.equal(readiness(report,chapter,venue(venueInput)).state,'ready');
});

test('两路帧交错顺序不影响已选定的成对动作、停台边界与回放',()=>{
  const pairA=(slot:'a'|'b'):Intent=>({kind:'pair',program:'opening',group:1,slot,...pairBody});
  const pairB=(slot:'a'|'b'):Intent=>({kind:'pair',program:'opening',group:2,slot,
    at:1000,lane:'music',level:300,fade:100});
  const orders:Intent[][]=[
    [pairA('a'),pairA('b'),pairB('a'),pairB('b')],
    [pairA('b'),pairA('a'),pairB('b'),pairB('a')],
    [pairA('a'),pairA('b'),pairB('b'),pairB('a')],
  ];
  const outcomes=orders.map(order=>{
    const events=finalized([open,{kind:'part',program:'opening',duration:5000},...order,
      {kind:'hold',program:'opening',at:2000,reason:'换幕确认'},
      {kind:'release',program:'opening',at:2500},
      {kind:'end',program:'opening'}]);
    const report=read(wire(events),23);
    const chapter=report.chapters[0]!;
    assert.equal(report.issues.length,0);
    assert.deepEqual(chapter.pairs.map(p=>p.state),['adopted','adopted']);
    return {chapter,lanes:report.show!.lanes};
  });
  const content=(c:typeof outcomes[0]['chapter'])=>c.actions.map(a=>{
    const {sequence:_,...rest}=a.event;
    return rest;
  });
  assert.deepEqual(content(outcomes[1]!.chapter),content(outcomes[0]!.chapter));
  assert.deepEqual(content(outcomes[2]!.chapter),content(outcomes[0]!.chapter));
  for (const at of [250,1050,2100,2600]) {
    const expected=simulate(outcomes[0]!.lanes,outcomes[0]!.chapter,at);
    for (const other of outcomes.slice(1)) {
      assert.deepEqual(simulate(other.lanes,other.chapter,at),expected,'时刻 '+at);
    }
  }
});

test('一路漏送或坏帧时等待的一路可定位，半个动作不进入模拟',()=>{
  const ev=(row:Intent,sequence:number):CueEvent=>({...row,sequence});
  const missing:CueEvent[]=[
    ev(open,1),
    ev({kind:'part',program:'opening',duration:5000},2),
    ev({kind:'pair',program:'opening',group:1,slot:'a',...pairBody},3),
    ev({kind:'cue',program:'opening',at:150,lane:'music',level:600,fade:300},5),
    ev({kind:'end',program:'opening'},6),
  ];
  const dropped=read(wire(missing));
  assert.deepEqual(dropped.missing.map(m=>[m.first,m.last]),[[4,4]]);
  const chapter=dropped.chapters[0]!;
  assert.deepEqual(chapter.actions.map(a=>a.event.kind),['cue']);
  assert.equal(chapter.pairs[0]!.state,'waiting');
  assert.deepEqual(chapter.pairs[0]!.waitingFor,['b']);
  assert.deepEqual(chapter.pairs[0]!.sources.map(s=>[s.slot,s.event.sequence]),[['a',3]]);
  assert.ok(chapter.hazards.includes('sequence-gap'));
  assert.ok(chapter.hazards.includes('pair-incomplete'));
  assert.equal(readiness(dropped,chapter,venue(venueInput)).state,'held');
  assert.throws(()=>handoff(dropped,venue(venueInput),'opening'),has('handoff-blocked'));
  const section=damage(dropped);
  assert.equal(section.sections[0]!.status,'held');
  assert.deepEqual(section.pairs[0]!.groups[0]!.waitingFor,['b']);

  const withBad:Intent[]=[
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody},
    {kind:'cue',program:'opening',at:150,lane:'music',level:600,fade:300},
    {kind:'end',program:'opening'},
  ];
  const broken=read(framedDamage(rowsOf(withBad),3));
  assert.ok(broken.medium.faults.some(f=>f.kind==='bad-tag'));
  assert.deepEqual(broken.missing.map(m=>[m.first,m.last]),[[4,4]]);
  const damagedChapter=broken.chapters[0]!;
  assert.deepEqual(damagedChapter.actions.map(a=>a.event.kind),['cue']);
  assert.deepEqual(damagedChapter.pairs[0]!.waitingFor,['b']);
  assert.ok(damagedChapter.hazards.includes('media-gap'));
  assert.ok(damagedChapter.hazards.includes('pair-incomplete'));
  const forensics=damage(broken);
  assert.ok(forensics.sections[0]!.damage.some(box=>box.reason==='bad-tag'));
  assert.deepEqual(forensics.pairs[0]!.groups[0]!.waitingFor,['b']);
});

test('同号不同读数被拒并标记，纠正重传后仍可成对',()=>{
  const events=finalized([
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody,level:501},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody},
    {kind:'end',program:'opening'},
  ]);
  const report=read(wire(events));
  assert.equal(report.issues.length,1);
  assert.equal(report.issues[0]!.code,'pair-mismatch');
  assert.equal(report.issues[0]!.sequence,4);
  assert.equal(report.issues[0]!.program,'opening');
  const chapter=report.chapters[0]!;
  assert.ok(chapter.hazards.includes('pair-mismatch'));
  assert.equal(chapter.pairs[0]!.state,'adopted');
  assert.deepEqual(chapter.pairs[0]!.sources.map(s=>[s.slot,s.event.sequence]),[['a',3],['b',5]]);
  assert.equal(chapter.actions.length,1);
  assert.equal(readiness(report,chapter,venue(venueInput)).state,'held');
});

test('同路重复、动作号越界与迟到序号都有明确异常',()=>{
  const report=read(wire(rowsOf([
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:6,slot:'b',at:900,lane:'music',level:300,fade:100},
    {kind:'end',program:'opening'},
  ])));
  assert.deepEqual(report.issues.map(i=>i.code),['pair-slot','pair-group']);
  const chapter=report.chapters[0]!;
  assert.equal(chapter.actions.length,0);
  assert.deepEqual(chapter.pairs[0]!.waitingFor,['b']);
  const resent=read(Buffer.concat([wire(rowsOf([
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody},
    {kind:'end',program:'opening'},
  ])),pack({kind:'pair',program:'opening',group:1,slot:'a',...pairBody,sequence:3})]));
  assert.equal(resent.duplicates,1);
  assert.equal(resent.issues.length,0);
  assert.equal(resent.chapters[0]!.actions.length,1);
});

test('确认进入演出件后，迟到内容只产生待核修订',()=>{
  const base:Intent[]=[
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody},
    {kind:'end',program:'opening'},
  ];
  const confirmed=finalized([...base]);
  const before=read(wire(confirmed));
  const room=venue(venueInput);
  const packet=handoff(before,room,'opening');
  assert.equal(verify(before,room,packet).digest,packet.digest);

  const digest=before.chapters[0]!.programDigest!;
  const late:Intent[]=[
    ...base,
    {kind:'check',program:'opening',reviewer:'li',digest},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody,level:999},
    {kind:'close',operator:'zhao'},
  ];
  const after=read(wire(rowsOf(late)));
  const chapter=after.chapters[0]!;
  assert.equal(after.issues.length,0);
  assert.equal(chapter.programDigest,digest);
  assert.equal(chapter.review?.event.reviewer,'li');
  assert.equal(chapter.actions.length,1);
  assert.equal((chapter.actions[0]!.event as {level:number}).level,500);
  assert.equal(chapter.pairs[0]!.state,'revised');
  assert.equal(chapter.pairs[0]!.pending.length,1);
  assert.equal(chapter.pairs[0]!.pending[0]!.event.sequence,7);
  assert.equal(chapter.pairs[0]!.pending[0]!.slot,'a');
  assert.equal((chapter.pairs[0]!.pending[0]!.event as {level:number}).level,999);
  assert.deepEqual(chapter.pairs[0]!.sources.map(s=>[s.slot,s.event.sequence]),[['a',3],['b',4]]);
  assert.equal(readiness(after,chapter,room).state,'ready');
  const reissued=handoff(after,room,'opening');
  assert.equal(reissued.chapter.digest,packet.chapter.digest);
  assert.deepEqual(reissued.actions,packet.actions);
  assert.deepEqual(reissued.chapter.ordinals,packet.chapter.ordinals);
  assert.equal(reissued.review?.event.reviewer,'li');
  assert.equal(reissued.source.sha256===packet.source.sha256,false);
  assert.throws(()=>verify(after,room,packet),has('source-changed'));
});

test('停台期间合提示不落地，恢复后重传可成对',()=>{
  const events=finalized([
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'hold',program:'opening',at:500,reason:'换幕确认'},
    {kind:'pair',program:'opening',group:1,slot:'a',at:900,lane:'front',level:500,fade:100},
    {kind:'pair',program:'opening',group:1,slot:'b',at:900,lane:'front',level:500,fade:100},
    {kind:'release',program:'opening',at:800},
    {kind:'pair',program:'opening',group:1,slot:'b',at:900,lane:'front',level:500,fade:100},
    {kind:'end',program:'opening'},
  ]);
  const report=read(wire(events),31);
  assert.deepEqual(report.issues.map(i=>[i.code,i.sequence]),[['held-cue',5]]);
  const chapter=report.chapters[0]!;
  assert.equal(chapter.pairs[0]!.state,'adopted');
  assert.deepEqual(chapter.pairs[0]!.sources.map(s=>[s.slot,s.event.sequence]),[['a',4],['b',7]]);
  assert.deepEqual(chapter.actions.map(a=>a.event.kind),['hold','release','cue']);
  assert.ok(chapter.hazards.includes('held-cue'));
  const at950=simulate(report.show!.lanes,chapter,950);
  assert.equal(at950.onHold,true);
  assert.deepEqual(at950.output.map(o=>o.level),[30,0]);
  assert.deepEqual(at950.applied,[]);
});

test('合提示行可经 JSONL 编码成帧',()=>{
  const events=rowsOf([
    open,
    {kind:'part',program:'opening',duration:5000},
    {kind:'pair',program:'opening',group:1,slot:'a',...pairBody},
    {kind:'pair',program:'opening',group:1,slot:'b',...pairBody},
    {kind:'end',program:'opening'},
  ]);
  const lines=Buffer.from(events.map(row=>JSON.stringify(row)).join('\n'));
  const out:Buffer[]=[];
  const encoder=new RowEncoder(data=>out.push(Buffer.from(data)));
  for (let at=0;at<lines.length;at+=5) encoder.append(lines.subarray(at,at+5));
  encoder.finish();
  assert.deepEqual(Buffer.concat(out),wire(events));
  const report=read(Buffer.concat(out),11);
  assert.equal(report.chapters[0]!.pairs[0]!.state,'adopted');
});

test('千组交错合提示混入坏帧：复核一致且报告在 128 MiB 峰值内生成',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pair-scale-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const input:Intent[]=[
    open,
    {kind:'part',program:'gala',duration:3_600_000},
  ];
  for (let i=1;i<=1000;i++) {
    input.push({kind:'pair',program:'gala',group:i,slot:'a',
      at:i*3000,lane:i%2?'front':'music',level:100+(i%500),fade:1000});
  }
  for (let i=1;i<=1000;i++) {
    input.push({kind:'pair',program:'gala',group:i,slot:'b',
      at:i*3000,lane:i%2?'front':'music',level:100+(i%500),fade:1000});
  }
  input.push({kind:'cue',program:'gala',at:3_100_000,lane:'front',level:200,fade:0});
  input.push({kind:'hold',program:'gala',at:3_200_000,reason:'中场'});
  input.push({kind:'release',program:'gala',at:3_300_000});
  input.push({kind:'end',program:'gala'});
  const badIndex=2+1000+499;
  const damaged=framedDamage(rowsOf(input),badIndex);
  const digest=read(damaged).chapters[0]!.programDigest!;
  assert.ok(digest);
  const events=rowsOf([...input,
    {kind:'check',program:'gala',reviewer:'li',digest},
    {kind:'close',operator:'zhao'},
  ]);
  const reel=framedDamage(events,badIndex);
  const narrow=read(reel,113);
  const wide=read(reel,4096);
  assert.deepEqual(narrow,wide);
  assert.ok(narrow.medium.faults.some(f=>f.kind==='bad-tag'));
  assert.deepEqual(narrow.missing.map(m=>[m.first,m.last]),[[1502,1502]]);
  const chapter=narrow.chapters[0]!;
  assert.equal(chapter.actions.length,1002);
  assert.equal(chapter.pairs.length,1000);
  assert.equal(chapter.pairs.filter(p=>p.state==='adopted').length,999);
  assert.equal(chapter.pairs[499]!.state,'waiting');
  assert.deepEqual(chapter.pairs[499]!.waitingFor,['b']);
  assert.deepEqual(chapter.pairs[499]!.sources.map(s=>s.slot),['a']);
  assert.ok(chapter.hazards.includes('media-gap'));
  assert.ok(chapter.hazards.includes('sequence-gap'));
  assert.ok(chapter.hazards.includes('pair-incomplete'));
  assert.equal(chapter.review?.event.reviewer,'li');
  const room=venue(venueInput);
  const review=collectReview(narrow,room);
  assert.equal(review.length,1);
  assert.equal(review[0]!.decision,'held');
  assert.equal(review[0]!.pairs.length,1000);
  assert.equal(readiness(narrow,chapter,room).state,'held');

  const reelPath=join(dir,'gala.tcd');
  const venuePath=join(dir,'hall.json');
  await writeFile(reelPath,reel);
  await writeFile(venuePath,JSON.stringify(venueInput));
  const listed=cli(['pairs',reelPath]);
  assert.equal(listed.pairs[0].groups.length,1000);
  const single=cli(['pairs',reelPath,'gala']);
  assert.deepEqual(single.groups[499].waitingFor,['b']);
  assert.equal(cli(['pairs',reelPath,'absent'],1).code,'program-name');
  const reviewed=cli(['review',reelPath,venuePath]);
  assert.equal(reviewed[0].decision,'held');
  assert.equal(reviewed[0].pairs[499].state,'waiting');

  const script=join(dir,'measure.mjs');
  const url=(path:string)=>JSON.stringify(pathToFileURL(resolve(path)).href);
  await writeFile(script,`
import {readReel} from ${url('dist/src/io/store.js')};
import {collectReview} from ${url('dist/src/desk/route.js')};
import {venue} from ${url('dist/src/desk/venue.js')};
import {readFile} from 'node:fs/promises';
const report=await readReel(process.argv[2],4096);
const sheet=venue(JSON.parse(await readFile(process.argv[3],'utf8')));
const text=JSON.stringify(collectReview(report,sheet));
process.stdout.write(JSON.stringify({maxRssKb:process.resourceUsage().maxRSS,bytes:text.length})+'\\n');
`);
  const run=spawnSync(process.execPath,[script,reelPath,venuePath],{encoding:'utf8',timeout:120000});
  assert.equal(run.status,0,run.stderr);
  const measured=JSON.parse(run.stdout) as {maxRssKb:number;bytes:number};
  assert.ok(measured.bytes>0);
  assert.ok(measured.maxRssKb<=128*1024,'复核报告峰值 '+measured.maxRssKb+' KiB 超过 128 MiB');
});
