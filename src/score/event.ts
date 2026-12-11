import { array, enumValue, fail, fields, hex, integer, name, record, text } from './value.js';

export const CATEGORIES = ['light','audio'] as const;
export type Category = typeof CATEGORIES[number];
export interface Lane {
  id:string;
  category:Category;
  safe:number;
}
export type DeskMode = 'rehearsal'|'performance';
export type PairSlot = 'a'|'b';
export type Intent =
  | {kind:'open';show:string;revision:number;mode:DeskMode;lanes:Lane[]}
  | {kind:'part';program:string;duration:number}
  | {kind:'cue';program:string;at:number;lane:string;level:number;fade:number}
  | {kind:'pair';program:string;group:number;slot:PairSlot;at:number;lane:string;level:number;fade:number}
  | {kind:'hold';program:string;at:number;reason:string}
  | {kind:'release';program:string;at:number}
  | {kind:'end';program:string}
  | {kind:'check';program:string;reviewer:string;digest:string}
  | {kind:'close';operator:string};
export type CueEvent=Intent & {sequence:number};
const KEYS={
  open:['show','revision','mode','lanes'],
  part:['program','duration'],
  cue:['program','at','lane','level','fade'],
  pair:['program','group','slot','at','lane','level','fade'],
  hold:['program','at','reason'],
  release:['program','at'],
  end:['program'],
  check:['program','reviewer','digest'],
  close:['operator'],
};
export const MAX_TIME=3_600_000;
export const MAX_LANES=64;
function lane(v:unknown):Lane {
  const item=record(v);
  fields(item,['id','category','safe']);
  return {id:name(item.id),category:enumValue(item.category,CATEGORIES),safe:integer(item.safe,0,1000)};
}
export function event(value:unknown):CueEvent {
  const v=record(value);
  const kind=enumValue(v.kind,Object.keys(KEYS) as (keyof typeof KEYS)[]);
  fields(v,['kind','sequence',...KEYS[kind]]);
  const sequence=integer(v.sequence,1,16384);
  if (kind==='open') {
    const lanes=array(v.lanes,MAX_LANES,lane);
    if (!lanes.length || new Set(lanes.map(l=>l.id)).size!==lanes.length) fail('lanes','通道声明缺失或重复');
    return {kind,sequence,show:name(v.show),revision:integer(v.revision,1,65535),
      mode:enumValue(v.mode,['rehearsal','performance'] as const),lanes};
  }
  if (kind==='close') return {kind,sequence,operator:name(v.operator)};
  const program=name(v.program);
  if (kind==='part') return {kind,sequence,program,duration:integer(v.duration,1,MAX_TIME)};
  if (kind==='end') return {kind,sequence,program};
  if (kind==='check') return {kind,sequence,program,reviewer:name(v.reviewer),digest:hex(v.digest)};
  const at=integer(v.at,0,MAX_TIME);
  if (kind==='release') return {kind,sequence,program,at};
  if (kind==='hold') return {kind,sequence,program,at,reason:text(v.reason,320)};
  const cueBody={at,lane:name(v.lane),level:integer(v.level,0,1000),fade:integer(v.fade,0,60_000)};
  if (kind==='pair') {
    const group=integer(v.group,1,16384);
    const slot=enumValue(v.slot,['a','b'] as const);
    if (group>=sequence) fail('pair-group','合提示动作号必须小于记录序号');
    return {kind,sequence,program,group,slot,...cueBody};
  }
  return {kind,sequence,program,...cueBody};
}
