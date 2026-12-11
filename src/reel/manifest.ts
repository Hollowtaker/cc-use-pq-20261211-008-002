import type { IntakeReport } from './intake.js';
import { MAX_REEL } from './transport.js';
import { array, digest, fail, fields, hex, integer, name, record, stable } from '../score/value.js';

interface Declared {
  program:string;
  from:number;
  until:number;
  expectedActions:number;
}
export interface ReelManifest {
  format:'tour-reel-manifest/1';
  tour:string;
  revision:number;
  bytes:number;
  hash:string;
  contents:Declared[];
}
function declared(v:unknown):Declared {
  const r=record(v);
  fields(r,['program','from','until','expectedActions']);
  const from=integer(r.from,0,MAX_REEL-1);
  return {program:name(r.program),from,until:integer(r.until,from+1,MAX_REEL),
    expectedActions:integer(r.expectedActions,0,2048)};
}
export function manifest(v:unknown):ReelManifest {
  const r=record(v);
  fields(r,['format','tour','revision','bytes','hash','contents']);
  if (r.format!=='tour-reel-manifest/1') fail('manifest-format','旧登记单无法用于此采集卷');
  const bytes=integer(r.bytes,1,MAX_REEL);
  const contents=array(r.contents,64,declared);
  let last=0;
  const names=new Set<string>();
  for (const row of contents) {
    if (row.from<last || row.until>bytes) fail('manifest-order','声明的节目区间相交或越界');
    if (names.has(row.program)) fail('manifest-repeat','出现在登记单上的节目不能重复');
    names.add(row.program);
    last=row.until;
  }
  return {format:'tour-reel-manifest/1',tour:name(r.tour),revision:integer(r.revision,1,65535),
    bytes,hash:hex(r.hash),contents};
}

export function declare(report:IntakeReport):ReelManifest {
  if (!report.show || !report.complete || report.medium.faults.length || report.issues.length || report.missing.length) {
    fail('manifest-scope','登记单只用于边界齐全的原始卷');
  }
  return {format:'tour-reel-manifest/1',tour:report.show.show,revision:report.show.revision,
    bytes:report.medium.bytes,hash:report.medium.sha256,contents:report.chapters.map(ch=>{
      if (!ch.ended || ch.hazards.length) fail('manifest-program','节目尚未干净封存');
      return {program:ch.name,from:ch.started.from,until:ch.ended.until,expectedActions:ch.actions.length};
    })};
}
export function checkManifest(report:IntakeReport, declaration:ReelManifest) {
  const present=new Map(report.chapters.map(c=>[c.name,c]));
  const recorded=new Set(declaration.contents.map(c=>c.program));
  const entries=declaration.contents.map(entry=>{
    const ch=present.get(entry.program);
    const issues:string[]=[];
    if (!ch) issues.push('missing');
    else {
      if (ch.started.from!==entry.from || ch.ended?.until!==entry.until) issues.push('range');
      if (ch.actions.length!==entry.expectedActions) issues.push('count');
      if (ch.hazards.length) issues.push('held');
    }
    return {program:entry.program,expected:[entry.from,entry.until],actual:ch?[ch.started.from,ch.ended?.until ?? null]:null,issues};
  });
  const extra=report.chapters.filter(ch=>!recorded.has(ch.name)).map(ch=>ch.name);
  const complete=report.complete && report.medium.sha256===declaration.hash && report.medium.bytes===declaration.bytes;
  const sameShow=report.show?.show===declaration.tour && report.show?.revision===declaration.revision;
  return {complete,sameShow,verified:complete && sameShow && !extra.length && entries.every(e=>!e.issues.length),
    entries,extra,manifestDigest:digest(stable(declaration))};
}
