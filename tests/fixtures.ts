import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { type CueEvent, type DeskMode, type Intent } from '../src/score/event.js';
import { Intake } from '../src/reel/intake.js';
import { pack } from '../src/reel/transport.js';
import { DeskError } from '../src/score/value.js';

export const lanes=[
  {id:'front',category:'light',safe:30},
  {id:'music',category:'audio',safe:0},
] as const;
export const venueInput={
  format:'cue-venue/1',venue:'river-hall',revision:1,
  outputs:[{socket:'left',category:'light',ceiling:800},{socket:'desk',category:'audio',ceiling:650}],
  connections:[{lane:'front',socket:'left'},{lane:'music',socket:'desk'}],
};
export function rows(input:Intent[]):CueEvent[] {
  return input.map((v,index)=>({...v,sequence:index+1}));
}
export function wire(events:readonly CueEvent[]):Buffer {
  return Buffer.concat(events.map(pack));
}
export function read(bytes:Buffer,width=83) {
  const intake=new Intake();
  for (let i=0;i<bytes.length;i+=width) intake.append(bytes.subarray(i,i+width));
  return intake.finish();
}
export function score(mode:DeskMode='performance',revision=1,light=630):CueEvent[] {
  const input:Intent[]=[
    {kind:'open',show:'highland',revision,mode,lanes:lanes.map(l=>({...l}))},
    {kind:'part',program:'opening',duration:3000},
    {kind:'cue',program:'opening',at:0,lane:'front',level:light,fade:600},
    {kind:'cue',program:'opening',at:100,lane:'music',level:600,fade:600},
    {kind:'hold',program:'opening',at:400,reason:'换幕确认🎼'},
    {kind:'release',program:'opening',at:900},
    {kind:'cue',program:'opening',at:1200,lane:'music',level:300,fade:0},
    {kind:'end',program:'opening'},
    {kind:'part',program:'finale',duration:1800},
    {kind:'cue',program:'finale',at:0,lane:'music',level:420,fade:700},
    {kind:'end',program:'finale'},
  ];
  const report=read(wire(rows(input)));
  for (const ch of report.chapters) {
    assert.ok(ch.programDigest);
    input.push({kind:'check',program:ch.name,reviewer:'li',digest:ch.programDigest});
  }
  input.push({kind:'close',operator:'zhao'});
  return rows(input);
}

export function has(code:string) {
  return (error:unknown)=>error instanceof DeskError && error.code===code;
}

export function cli(args:string[],expected=0) {
  const run=spawnSync(process.execPath,['dist/src/cli.js',...args],
    {encoding:'utf8',timeout:30000,maxBuffer:64*1024*1024});
  assert.ifError(run.error);
  assert.equal(run.status,expected,run.stderr || run.stdout);
  return JSON.parse(expected?run.stderr:run.stdout);
}

export function framedDamage(items:CueEvent[],index:number):Buffer {
  const parts=items.map(pack);
  const changed=Buffer.from(parts[index]!);
  changed[changed.length-2]=(changed[changed.length-2]!+1)&255;
  parts[index]=changed;
  return Buffer.concat(parts);
}
