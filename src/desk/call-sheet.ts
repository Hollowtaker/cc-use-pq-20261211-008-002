import type { IntakeReport } from '../reel/intake.js';
import { MAX_TIME } from '../score/event.js';
import { simulate } from '../score/timeline.js';
import { array, digest, fail, fields, integer, name, record, stable } from '../score/value.js';
import { readiness, type Venue, venueDigest } from './venue.js';

interface Booking {
  program:string;
  start:number;
  slot:number;
  reserve:number;
}
export interface CallSheet {
  format:'call-sheet/1';
  tour:string;
  venue:string;
  programmes:Booking[];
}

const LIMIT=24*MAX_TIME;
function booking(value:unknown):Booking {
  const row=record(value);
  fields(row,['program','start','slot','reserve']);
  return {program:name(row.program),start:integer(row.start,0,LIMIT),
    slot:integer(row.slot,1,MAX_TIME),reserve:integer(row.reserve,0,600_000)};
}
export function callSheet(value:unknown):CallSheet {
  const row=record(value);
  fields(row,['format','tour','venue','programmes']);
  if (row.format!=='call-sheet/1') fail('sheet-version','无法读取此节目预约格式');
  const programmes=array(row.programmes,64,booking).sort((a,b)=>a.start-b.start);
  if (!programmes.length) fail('sheet-empty','节目安排为空');
  const used=new Set<string>();
  let earliest=0;
  for (const b of programmes) {
    if (used.has(b.program)) fail('booking-duplicate','节目安排出现重复节目 '+b.program);
    if (b.start<earliest) fail('booking-overlap','场次和换场预留时间发生冲突');
    const end=b.start+b.slot+b.reserve;
    if (end>LIMIT) fail('booking-cap','整场排期超过可表示范围');
    earliest=end;
    used.add(b.program);
  }
  return {format:'call-sheet/1',tour:name(row.tour),venue:name(row.venue),programmes};
}

export interface BookingDecision {
  program:string;
  region:{from:number;until:number;next:number};
  ready:boolean;
  reasons:string[];
  assignedSockets:string[];
  duration:number|null;
  source:{from:number;until:number|null}|null;
}
export function tourReview(report:IntakeReport, venue:Venue, sheet:CallSheet) {
  if (report.show?.show!==sheet.tour || venue.venue!==sheet.venue) {
    fail('booking-source','节目预约、采集卷与场地不对应');
  }
  const byName=new Map(report.chapters.map(ch=>[ch.name,ch]));
  const decisions:BookingDecision[]=sheet.programmes.map(b=>{
    const chapter=byName.get(b.program);
    const state=chapter?readiness(report,chapter,venue):null;
    const reasons=state ? [...state.reasons] : ['no-material'];
    if (state?.state==='rehearsal') reasons.push('rehearsal-only');
    if (chapter && chapter.duration>b.slot) reasons.push('exceeds-slot');
    return {program:b.program,region:{from:b.start,until:b.start+b.slot,next:b.start+b.slot+b.reserve},
      ready:reasons.length===0,reasons,assignedSockets:state?.assignments.map(x=>x.socket) ?? [],
      duration:chapter?.duration ?? null,source:chapter?{from:chapter.started.from,until:chapter.ended?.until ?? null}:null};
  });
  const listed=new Set(decisions.map(d=>d.program));
  const unscheduled=report.chapters.filter(c=>!listed.has(c.name)).map(c=>c.name);
  const identity={source:report.medium.sha256,venue:venueDigest(venue),schedule:digest(stable(sheet))};
  return {...identity,decisions,unscheduled};
}

export function atBooking(report:IntakeReport, venue:Venue, sheet:CallSheet, at:number) {
  integer(at,0,LIMIT);
  const tour=tourReview(report,venue,sheet);
  const playing=tour.decisions.find(x=>x.region.from<=at && at<x.region.until);
  const waiting=tour.decisions.find(x=>x.region.until<=at && at<x.region.next);
  const show=report.show!;
  const muted=show.lanes.map(x=>({lane:x.id,level:x.safe}));
  if (!playing) return {at,state:waiting?'turnaround':'idle',program:waiting?.program ?? null,outputs:muted};
  const chapter=report.chapters.find(c=>c.name===playing.program);
  const local=at-playing.region.from;
  if (!chapter || !playing.ready || local>=chapter.duration) {
    return {at,state:!playing.ready?'blocked':'finished',program:playing.program,outputs:muted};
  }
  const values=simulate(show.lanes,chapter,local);
  return {at,state:values.onHold?'hold':'preview',program:playing.program,outputs:values.output};
}
