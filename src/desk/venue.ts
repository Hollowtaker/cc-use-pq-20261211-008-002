import type { IntakeReport } from '../reel/intake.js';
import { type Category, CATEGORIES } from '../score/event.js';
import type { ChapterReport, Simulation } from '../score/timeline.js';
import { simulate } from '../score/timeline.js';
import { array, digest, enumValue, fail, fields, integer, name, record, stable } from '../score/value.js';

interface Output {
  socket:string;
  category:Category;
  ceiling:number;
}
interface Connection {
  lane:string;
  socket:string;
}
export interface Venue {
  format:'cue-venue/1';
  venue:string;
  revision:number;
  outputs:Output[];
  connections:Connection[];
}

function output(v:unknown):Output {
  const r=record(v);
  fields(r,['socket','category','ceiling']);
  return {socket:name(r.socket),category:enumValue(r.category,CATEGORIES),
    ceiling:integer(r.ceiling,0,1000)};
}

function connection(v:unknown):Connection {
  const r=record(v);
  fields(r,['lane','socket']);
  return {lane:name(r.lane),socket:name(r.socket)};
}
export function venue(v:unknown):Venue {
  const r=record(v);
  fields(r,['format','venue','revision','outputs','connections']);
  if (r.format!=='cue-venue/1') fail('venue-format','无法读取场地表版式');
  const outputs=array(r.outputs,128,output).sort((a,b)=>a.socket.localeCompare(b.socket,'en'));
  const connections=array(r.connections,64,connection).sort((a,b)=>a.lane.localeCompare(b.lane,'en'));
  const slots=new Set(outputs.map(o=>o.socket));
  if (slots.size!==outputs.length) fail('socket-duplicate','输出端标识重复');
  if (new Set(connections.map(c=>c.lane)).size!==connections.length) fail('lane-duplicate','通道连接重复');
  if (new Set(connections.map(c=>c.socket)).size!==connections.length) fail('socket-exclusive','两条通道不可共用同一输出端');
  if (connections.some(c=>!slots.has(c.socket))) fail('socket','连接使用了未登记的输出端');
  return {format:'cue-venue/1',venue:name(r.venue),revision:integer(r.revision,1,65535),outputs,connections};
}

export function venueDigest(v:Venue):string {return digest(stable(v));}

export interface Assignment extends Output {
  lane:string;
  safe:number;
}
export interface VenueProblem {
  lane:string;
  code:'no-connection'|'wrong-category'|'safe-over-limit'|'cue-over-limit';
  sequence:number|null;
}
export interface Readiness {
  state:'ready'|'rehearsal'|'held';
  reasons:string[];
  assignments:Assignment[];
  problems:VenueProblem[];
}
export function readiness(report:IntakeReport, chapter:ChapterReport, sheet:Venue):Readiness {
  const assignments:Assignment[]=[];
  const problems:VenueProblem[]=[];
  const lanes=new Map((report.show?.lanes ?? []).map(l=>[l.id,l]));
  const sockets=new Map(sheet.outputs.map(o=>[o.socket,o]));
  const byLane=new Map(sheet.connections.map(c=>[c.lane,sockets.get(c.socket)!]));
  const required=new Set<string>();
  for (const row of chapter.actions) {
    if (row.event.kind==='cue') required.add(row.event.lane);
  }
  for (const id of required) {
    const l=lanes.get(id)!;
    const out=byLane.get(id);
    if (!out || out.category!==l.category || out.ceiling<l.safe) {
      problems.push({lane:id,sequence:null,
        code:!out?'no-connection':out.category!==l.category?'wrong-category':'safe-over-limit'});
    } else assignments.push({...out,lane:id,safe:l.safe});
  }
  for (const row of chapter.actions) {
    if (row.event.kind!=='cue') continue;
    const {lane,level,sequence}=row.event;
    const out=byLane.get(lane);
    if (out && level>out.ceiling) problems.push({lane,sequence,code:'cue-over-limit'});
  }
  const reasons=[...chapter.hazards];
  if (!report.complete) reasons.push('show-open');
  if (!chapter.ended) reasons.push('program-open');
  if (!chapter.review) reasons.push('not-reviewed');
  if (problems.length) reasons.push('venue-rejected');
  const state=reasons.length?'held':report.show?.mode==='rehearsal'?'rehearsal':'ready';
  return {state,reasons,assignments,problems};
}

export interface VenuePreview extends Simulation {
  status:Readiness['state'];
  sockets:{socket:string;level:number}[];
}
export function projectVenue(report:IntakeReport, chapter:ChapterReport, sheet:Venue, at:number):VenuePreview {
  if (!report.show) fail('show','采集卷没有正式开场');
  const plan=readiness(report,chapter,sheet);
  const state=simulate(report.show.lanes,chapter,at);
  const actual=new Map(state.output.map(row=>[row.lane,row.level]));
  return {...state,status:plan.state,
    sockets:plan.assignments.map(a=>({socket:a.socket,level:plan.state==='held'?a.safe:actual.get(a.lane)!}))};
}
