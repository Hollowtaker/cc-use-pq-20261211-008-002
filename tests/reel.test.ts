import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BODY, MAX_REEL, pack, Scanner, type CarrierFrame } from '../src/reel/transport.js';
import { RowEncoder } from '../src/reel/rows.js';
import { checkManifest, declare, manifest } from '../src/reel/manifest.js';
import { damage } from '../src/reel/forensics.js';
import { digest } from '../src/score/value.js';
import { framedDamage, has, read, score, wire } from './fixtures.js';

test('任意二段切分保留同一帧、相同证据位置和摘要',()=>{
  const parts=[pack({note:'灯🎼'}),pack({note:'音响'}),pack({note:'结束'})];
  const all=Buffer.concat(parts);
  for (let at=0;at<=all.length;at++) {
    const got:CarrierFrame[]=[];
    const source=new Scanner(f=>got.push(f));
    source.push(all.subarray(0,at));
    source.push(all.subarray(at));
    const report=source.finish();
    assert.equal(report.frames,3,'split '+at);
    assert.equal(report.bytes,all.length);
    assert.equal(report.sha256,digest(all));
    assert.equal(report.faults.length,0);
    assert.deepEqual(got.map(f=>f.from),[0,parts[0]!.length,parts[0]!.length+parts[1]!.length]);
    assert.deepEqual(got.map(f=>f.until),[parts[0]!.length,parts[0]!.length+parts[1]!.length,all.length]);
    assert.equal(JSON.parse(got[0]!.payload.toString()).note,'灯🎼');
  }
});

test('坏摘要及坏长度之后的完整合法帧不会被吞掉',()=>{
  const first=pack({a:'before'});
  const badTag=Buffer.from(pack({a:'invalid'}));
  badTag[11]=badTag[11]!^1;
  const badLength=Buffer.from(pack({a:'long'}));
  badLength.writeUInt32BE(MAX_BODY+1,4);
  const last=pack({a:'after'});
  const bytes=Buffer.concat([first,badTag,badLength,last]);
  const summaries=[];
  for (const width of [1,4,19,bytes.length]) {
    const got:CarrierFrame[]=[];
    const scanner=new Scanner(f=>got.push(f));
    for(let at=0;at<bytes.length;at+=width) scanner.push(bytes.subarray(at,at+width));
    const result=scanner.finish();
    assert.equal(result.frames,2);
    assert.equal(got[1]!.from,first.length+badTag.length+badLength.length);
    assert.equal(got[1]!.until,bytes.length);
    assert.equal(result.faults.find(f=>f.kind==='bad-tag')?.from,first.length);
    assert.equal(result.faults.find(f=>f.kind==='bad-length')?.from,first.length+badTag.length);
    summaries.push(result);
  }
  assert.deepEqual(summaries[0],summaries[3]);
});

test('短尾和无法识别的字节按不同范围报告',()=>{
  const good=pack({type:'ok'});
  const next=pack({type:'later'});
  const bytes=Buffer.concat([good,Buffer.from([7,8,9]),next.subarray(0,3)]);
  const reader=new Scanner(()=>undefined);
  for (const byte of bytes) reader.push(Buffer.from([byte]));
  assert.deepEqual(reader.finish().faults,[
    {kind:'skipped',from:good.length,until:good.length+3},
    {kind:'short-tail',from:good.length+3,until:bytes.length},
  ]);
  assert.throws(()=>reader.push(next),has('reader'));
});

test('单帧和整卷上限在正式接收前生效',()=>{
  const exact=pack('x'.repeat(MAX_BODY-2));
  assert.equal(exact.length,MAX_BODY+16);
  assert.throws(()=>pack('x'.repeat(MAX_BODY-1)),has('body-size'));
  const reader=new Scanner(()=>assert.fail('不能开始处理超过上限的输入'));
  assert.throws(()=>reader.push(Buffer.alloc(MAX_REEL+1)),has('reel-size'));
  assert.throws(()=>reader.finish(),has('reader'));
});

test('逐字节导入中文事件和结束时没有换行的 JSONL',()=>{
  const events=score();
  const lines=events.map(row=>JSON.stringify(row)).join('\n');
  const bytes=Buffer.from(lines);
  for (const width of [1,9,4096]) {
    const out:Buffer[]=[];
    const encoder=new RowEncoder(data=>out.push(data));
    for(let at=0;at<bytes.length;at+=width) encoder.append(bytes.subarray(at,at+width));
    const result=encoder.finish();
    const packed=Buffer.concat(out);
    assert.deepEqual(result,{frames:events.length,bytes:packed.length});
    assert.deepEqual(packed,wire(events));
    assert.throws(()=>encoder.append(Buffer.alloc(0)),has('row-closed'));
  }
});

test('事件超长、坏 JSON 和空行拒收并关闭编码器',()=>{
  for (const [raw,code] of [
    [Buffer.alloc(8193,65),'row-size'],
    [Buffer.from('{"sequence":\n'),'event-row'],
    [Buffer.from('\n'),'empty-event'],
    [Buffer.from([0xc0,0x20,0x0a]),'event-row'],
  ] as const) {
    const reader=new RowEncoder(()=>assert.fail('无效行进入输出'));
    assert.throws(()=>reader.append(raw),has(code));
    assert.throws(()=>reader.append(Buffer.from('a')),has('row-closed'));
  }
  const empty=new RowEncoder(()=>assert.fail('空内容进入输出'));
  assert.throws(()=>empty.finish(),has('rows'));
});

test('原件坏区后独立节目仍保留证据',()=>{
  const events=score();
  const good=read(wire(events));
  const broken=framedDamage(events,2);
  const a=read(broken,1);
  const b=read(broken,4096);
  assert.deepEqual(a,b);
  assert.ok(a.chapters[0]!.hazards.includes('media-gap'));
  assert.deepEqual(a.chapters[1]!.hazards,[]);
  assert.equal(a.chapters[1]!.programDigest,good.chapters[1]!.programDigest);
  const report=damage(a);
  assert.equal(report.sections[0]!.status,'held');
  assert.equal(report.sections[1]!.status,'clean');
  assert.ok(report.sections[0]!.damage.some(f=>f.reason==='bad-tag'));
  assert.equal(report.sections[1]!.damage.length,0);
  assert.deepEqual(a.missing.map(m=>[m.first,m.last]),[[3,3]]);
});

test('原卷声明回读会发现改动、错误节目计数与重复区间',()=>{
  const original=read(wire(score()));
  const declaration=declare(original);
  const roundTrip=manifest(JSON.parse(JSON.stringify(declaration)));
  assert.equal(checkManifest(original,roundTrip).verified,true);
  assert.deepEqual(roundTrip.contents.map(a=>a.expectedActions),[5,1]);
  const damaged=read(framedDamage(score(),2));
  assert.equal(checkManifest(damaged,roundTrip).verified,false);
  assert.equal(checkManifest(damaged,roundTrip).entries[1]!.issues.length,0);
  const forged=structuredClone(roundTrip);
  forged.contents[0]!.expectedActions++;
  const result=checkManifest(original,forged);
  assert.equal(result.complete,true);
  assert.deepEqual(result.entries[0]!.issues,['count']);
  assert.throws(()=>manifest({...roundTrip,contents:[roundTrip.contents[0],roundTrip.contents[0]]}),has('manifest-order'));
  assert.throws(()=>declare(damaged),has('manifest-scope'));
});
