import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundle, verifyBundle } from '../src/desk/bundle.js';
import { atBooking, callSheet, tourReview } from '../src/desk/call-sheet.js';
import { compare } from '../src/desk/compare.js';
import { handoff, verify } from '../src/desk/handoff.js';
import { handoverPlan, selection } from '../src/desk/handover-plan.js';
import { collectReview, pick, schedule } from '../src/desk/route.js';
import { covering, trace } from '../src/desk/trace.js';
import { projectVenue, readiness, venue } from '../src/desk/venue.js';
import { declare } from '../src/reel/manifest.js';
import { pack } from '../src/reel/transport.js';
import { laneHistory } from '../src/score/limits.js';
import { simulate } from '../src/score/timeline.js';
import { digest, stable } from '../src/score/value.js';
import { framedDamage, has, read, score, venueInput, wire } from './fixtures.js';

test('渐变按原位置回放，停台取消在途动作，恢复不会重放旧提示',()=>{
  const r=read(wire(score()));
  const chapter=r.chapters[0]!;
  const a=simulate(r.show!.lanes,chapter,300);
  assert.deepEqual(a.output,[{lane:'front',level:330},{lane:'music',level:200}]);
  assert.deepEqual(a.applied.map(e=>e.sequence),[3,4]);
  assert.equal(a.evidence.length,2);
  const held=simulate(r.show!.lanes,chapter,400);
  assert.equal(held.onHold,true);
  assert.deepEqual(held.output.map(x=>x.level),[30,0]);
  const resumed=simulate(r.show!.lanes,chapter,900);
  assert.equal(resumed.onHold,false);
  assert.deepEqual(resumed.output.map(x=>x.level),[30,0]);
  const b=simulate(r.show!.lanes,chapter,1200);
  assert.deepEqual(b.output.map(x=>x.level),[30,300]);
  assert.throws(()=>simulate(r.show!.lanes,chapter,3001),has('seek'));
});

test('停台会扣掉两条在途渐变未发生的部分',()=>{
  const r=read(wire(score()));
  const values=laneHistory(r.show!.lanes,r.chapters[0]!);
  assert.deepEqual(values.map(row=>[row.used,row.transitionMs,row.interruptionCount]),[[1,400,1],[2,300,1]]);
  assert.deepEqual(values.map(row=>row.firstSequence),[3,4]);
  assert.deepEqual(values.map(row=>row.lastSequence),[3,7]);
  assert.deepEqual(values.map(row=>row.greatest),[630,600]);
  const reviewed=collectReview(r,venue(venueInput));
  assert.equal(reviewed[0]!.usage[1]!.transitionMs,300);
  assert.equal(reviewed[0]!.review,'li');
});

test('排练能预览但不签发演出件，坏演出只阻塞涉事节目',()=>{
  const room=venue(venueInput);
  const rehearsal=read(wire(score('rehearsal')));
  assert.equal(readiness(rehearsal,rehearsal.chapters[0]!,room).state,'rehearsal');
  assert.equal(projectVenue(rehearsal,rehearsal.chapters[0]!,room,300).sockets[0]!.level,330);
  assert.throws(()=>handoff(rehearsal,room,'opening'),has('handoff-blocked'));
  const damaged=read(framedDamage(score(),2));
  const held=projectVenue(damaged,damaged.chapters[0]!,room,350);
  assert.equal(held.status,'held');
  assert.ok(held.sockets.every(s=>s.level===0));
  assert.throws(()=>handoff(damaged,room,'opening'),has('handoff-blocked'));
  const finished=handoff(damaged,room,'finale');
  assert.equal(finished.program,'finale');
  assert.equal(verify(damaged,room,finished).digest,finished.digest);
});

test('场地接线缺失、类型错误和水平超限有具体通道依据',()=>{
  const r=read(wire(score()));
  const baseline=venue(venueInput);
  const changed=venue({...venueInput,outputs:venueInput.outputs.map(o=>o.socket==='left'?{...o,ceiling:400}:o),
    connections:venueInput.connections.filter(c=>c.lane!=='music')});
  const ch=r.chapters[0]!;
  assert.equal(readiness(r,ch,baseline).state,'ready');
  const current=readiness(r,ch,changed);
  assert.equal(current.state,'held');
  assert.deepEqual(current.problems,[{lane:'music',sequence:null,code:'no-connection'},
    {lane:'front',sequence:3,code:'cue-over-limit'}]);
  const review=collectReview(r,changed).at(0)!;
  assert.equal(review.problems.find(p=>p.sequence===3)?.frame?.from,ch.actions[0]!.origin.from);
  const crossed=venue({...venueInput,connections:[{lane:'front',socket:'desk'}]});
  assert.ok(readiness(r,ch,crossed).problems.some(p=>p.code==='wrong-category'));
  assert.throws(()=>venue({...venueInput,connections:[{lane:'front',socket:'desk'},{lane:'music',socket:'desk'}]}),has('socket-exclusive'));
});

test('事件重传不会创建第二条提示，同号异内容会标记原节目',()=>{
  const source=score();
  const origin=source[2]!;
  const idempotent=read(Buffer.concat([wire(source),pack(origin)]));
  assert.equal(idempotent.duplicates,1);
  assert.equal(idempotent.chapters[0]!.actions.length,5);
  assert.equal(idempotent.issues.length,0);
  const changed={...origin,program:'finale',level:401};
  const dispute=read(Buffer.concat([wire(source),pack(changed)]));
  assert.equal(dispute.duplicates,0);
  assert.equal(dispute.issues[0]!.code,'sequence-conflict');
  assert.equal(dispute.issues[0]!.program,'opening');
  assert.ok(dispute.chapters.every(ch=>ch.hazards.includes('sequence-conflict')));
  assert.equal(dispute.chapters[0]!.actions.length,5);
  assert.throws(()=>handoff(dispute,venue(venueInput),'opening'),has('handoff-blocked'));
});

test('过早的核对与已经封场的新事件被拒收',()=>{
  const events=score();
  const early=events.slice(0,3);
  const row={kind:'check',program:'opening',reviewer:'li',sequence:4,digest:'a'.repeat(64)};
  const r=read(Buffer.concat([wire(early),pack(row)]));
  assert.equal(r.issues[0]!.code,'review-target');
  assert.equal(r.complete,false);
  assert.equal(r.chapters[0]!.review,null);
  assert.ok(r.chapters[0]!.hazards.includes('missing-end'));
  const late=pack({kind:'part',program:'extra',sequence:events.length+1,duration:7});
  const closed=read(Buffer.concat([wire(events),late]));
  assert.equal(closed.issues[0]!.code,'closed-show');
  assert.equal(closed.chapters.length,2);
});

test('已签发件绑定原卷、场地以及真实动作',()=>{
  const raw=wire(score());
  const r=read(raw,1);
  const venue1=venue(venueInput);
  const issued=handoff(r,venue1,'opening');
  assert.equal(issued.review.event.reviewer,'li');
  assert.deepEqual(verify(read(raw,661),venue1,issued),issued);
  const otherRoom=venue({...venueInput,revision:2});
  assert.throws(()=>verify(r,otherRoom,issued),has('venue-changed'));
  const newReel=read(wire(score('performance',2,450)));
  assert.throws(()=>verify(newReel,venue1,issued),has('source-changed'));
  const forged=structuredClone(issued);
  forged.actions[0]!.origin.from++;
  assert.throws(()=>verify(r,venue1,forged),has('packet-digest'));
  const {digest:_old,...body}=forged;
  assert.throws(()=>verify(r,venue1,{...body,digest:digest(stable(body))}),has('packet-replay'));
});

test('多节目交台按选定顺序验证每个节目并固定原卷声明',()=>{
  const r=read(wire(score()));
  const room=venue(venueInput);
  const reel=declare(r);
  const doc=bundle(r,room,reel,['finale','opening']);
  const checked=verifyBundle(r,room,doc);
  assert.deepEqual(checked.programmes,['finale','opening']);
  assert.equal(checked.source,r.medium.sha256);
  assert.equal(checked.verified,true);
  assert.throws(()=>bundle(r,room,reel,['opening','opening']),has('bundle-selection'));
  const {digest:_unused,...wrong}=structuredClone(doc);
  wrong.packs.reverse();
  assert.throws(()=>verifyBundle(r,room,{...wrong,digest:digest(stable(wrong))}),has('bundle-order'));
});

test('有固定绝对节目表时区分播出、换场、空闲和不可用预约',()=>{
  const r=read(wire(score()));
  const room=venue(venueInput);
  const calls=callSheet({format:'call-sheet/1',tour:'highland',venue:'river-hall',programmes:[
    {program:'finale',start:5000,slot:1700,reserve:150},
    {program:'opening',start:100,slot:3500,reserve:200},
    {program:'absent',start:7000,slot:2000,reserve:100},
  ]});
  const rep=tourReview(r,room,calls);
  assert.deepEqual(rep.decisions.map(d=>d.ready),[true,false,false]);
  assert.deepEqual(rep.decisions[1]!.reasons,['exceeds-slot']);
  assert.deepEqual(rep.decisions[2]!.reasons,['no-material']);
  assert.equal(atBooking(r,room,calls,0).state,'idle');
  assert.equal(atBooking(r,room,calls,300).state,'preview');
  assert.equal(atBooking(r,room,calls,500).state,'hold');
  assert.equal(atBooking(r,room,calls,3150).state,'finished');
  assert.equal(atBooking(r,room,calls,3700).state,'turnaround');
  assert.equal(atBooking(r,room,calls,5000).state,'blocked');
  assert.throws(()=>callSheet({...calls,programmes:[calls.programmes[0],{...calls.programmes[1],start:3650}]}),has('booking-overlap'));
});

test('全场顺序保留节目间空档及原卷指纹',()=>{
  const r=read(wire(score()));
  const timetable=schedule(r,venue(venueInput),700);
  assert.equal(timetable.duration,5500);
  assert.equal(timetable.sourceHash,r.medium.sha256);
  assert.deepEqual(pick(timetable,1000),{kind:'program',program:'opening',localTime:1000,status:'ready'});
  assert.deepEqual(pick(timetable,3000),{kind:'between',until:3700,next:'finale'});
  assert.deepEqual(pick(timetable,3700),{kind:'program',program:'finale',localTime:0,status:'ready'});
  assert.throws(()=>pick(timetable,timetable.duration),has('tour-time'));
  assert.throws(()=>schedule(r,venue(venueInput),-1),has('separation'));
});

test('下个场地的交台可以保留有效节目并明确未选择项',()=>{
  const r=read(wire(score()));
  const old=venue(venueInput);
  const next=venue({...venueInput,venue:'mountain',outputs:[{socket:'music-new',category:'audio',ceiling:500}],
    connections:[{lane:'music',socket:'music-new'}]});
  const selected=selection({show:'highland',revision:1,nextVenue:'mountain',
    entries:[{program:'finale',choice:'keep',ticket:'ticket-f'}]});
  const plan=handoverPlan(r,old,next,selected);
  assert.deepEqual(plan.lineup.map(i=>i.state),['undecided','eligible']);
  assert.deepEqual(plan.lineup[1]!.routing,[{lane:'music',from:'desk',to:'music-new'}]);
  assert.ok(plan.lineup[0]!.reason.includes('venue-rejected'));
  assert.throws(()=>handoverPlan(r,old,next,{...selected,nextVenue:'other'}),has('selection-source'));
  assert.throws(()=>selection({...selected,entries:[selected.entries[0],selected.entries[0]]}),has('selection-duplicate'));
});

test('排练修订对比区分同位置动作变化和保留的原字节出处',()=>{
  const old=read(wire(score('rehearsal',1,500)));
  const newOne=read(wire(score('performance',2,630)));
  const delta=compare(old,newOne);
  const first=delta.find(c=>c.program==='opening')!;
  assert.notEqual(first.earlier,first.later);
  assert.equal(first.cues.filter(d=>d.relation==='changed').length,1);
  assert.equal(first.cues.filter(d=>d.relation==='stable').length,4);
  const revision=first.cues.find(d=>d.relation==='changed')!;
  const from=revision.later[0]!.from;
  const located=trace(newOne,'opening');
  assert.ok(located.rows.some(r=>r.from===from && r.sequence===3));
  const clipped=covering(newOne,'opening',from,from+1);
  assert.deepEqual(clipped.selected.map(s=>s.sequence),[3]);
  assert.equal(clipped.faults.length,0);
  assert.throws(()=>compare(newOne,old),has('compare-show'));
});
