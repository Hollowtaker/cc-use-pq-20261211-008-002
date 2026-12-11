import type { IntakeReport } from '../reel/intake.js';
import { integer, fields, record, name, enumValue, array, fail, digest, stable } from '../score/value.js';
import type { Venue } from './venue.js';
import { readiness } from './venue.js';

type Choice='drop'|'keep';
interface Entry {
  program:string;
  choice:Choice;
  ticket:string;
}
interface Selection {
  show:string;
  revision:number;
  nextVenue:string;
  entries:Entry[];
}

function entry(input:unknown):Entry {
  const row=record(input);
  fields(row,['program','choice','ticket']);
  return {program:name(row.program),choice:enumValue(row.choice,['drop','keep'] as const),ticket:name(row.ticket)};
}
export function selection(input:unknown):Selection {
  const row=record(input);
  fields(row,['show','revision','nextVenue','entries']);
  const entries=array(row.entries,64,entry);
  if (new Set(entries.map(e=>e.program)).size!==entries.length) fail('selection-duplicate','对同一节目有重复交接决定');
  if (new Set(entries.map(e=>e.ticket)).size!==entries.length) fail('ticket-duplicate','交接决定号不能重复');
  return {show:name(row.show),revision:integer(row.revision,1,65535),nextVenue:name(row.nextVenue),entries};
}

export function handoverPlan(report:IntakeReport, oldVenue:Venue, newVenue:Venue, requested:Selection) {
  if (!report.show || report.show.show!==requested.show || report.show.revision!==requested.revision ||
      requested.nextVenue!==newVenue.venue || oldVenue.venue===newVenue.venue) {
    fail('selection-source','交台意向与原场次或目标场地不对应');
  }
  const chapters=new Map(report.chapters.map(ch=>[ch.name,ch]));
  const listed=new Map(requested.entries.map(e=>[e.program,e]));
  const invalid=requested.entries.filter(x=>!chapters.has(x.program)).map(x=>x.program);
  if (invalid.length) fail('selection-program','交台意向含未知节目 '+invalid.join(','));
  const lineup=report.chapters.map(ch=>{
    const picked=listed.get(ch.name);
    const previous=readiness(report,ch,oldVenue);
    const next=readiness(report,ch,newVenue);
    const oldSlots=new Map(previous.assignments.map(i=>[i.lane,i.socket]));
    const routing=next.assignments.map(a=>({lane:a.lane,from:oldSlots.get(a.lane) ?? null,to:a.socket}))
      .filter(r=>r.from!==r.to);
    const removed=previous.assignments.filter(p=>!next.assignments.some(a=>a.lane===p.lane)).map(p=>p.socket);
    const state=!picked?'undecided':picked.choice==='drop'?'omitted':next.state==='ready'?'eligible':'held';
    return {program:ch.name,state,previous:previous.state,reason:next.reasons,ticket:picked?.ticket ?? null,
      routing,unavailable:removed,problems:next.problems};
  });
  const summary={
    show:report.show.show,revision:report.show.revision,oldVenue:oldVenue.venue,newVenue:newVenue.venue,
    source:report.medium.sha256,lineup,
  };
  return {...summary,digest:digest(stable(summary))};
}
