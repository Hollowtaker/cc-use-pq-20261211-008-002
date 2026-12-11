import type { IntakeReport } from '../reel/intake.js';
import type { ChapterReport } from '../score/timeline.js';
import { stable, fail } from '../score/value.js';

interface CueDelta {
  sequence:number;
  from:number;
  until:number;
  signature:string;
}
interface Changed {
  key:string;
  earlier:CueDelta[];
  later:CueDelta[];
  relation:'stable'|'changed'|'only-earlier'|'only-later'|'ambiguous';
}
interface ChapterDelta {
  program:string;
  earlier:string|null;
  later:string|null;
  trust:{earlier:string[];later:string[]};
  cues:Changed[];
}

function collect(chapter:ChapterReport|undefined):Map<string,CueDelta[]> {
  const out=new Map<string,CueDelta[]>();
  for (const {event,origin} of chapter?.actions ?? []) {
    const {sequence,...body}=event;
    const key=stable([event.at,event.kind,event.kind==='cue'?event.lane:null]);
    const list=out.get(key) ?? [];
    list.push({sequence,...origin,signature:stable(body)});
    out.set(key,list);
  }
  return out;
}
function changes(a:ChapterReport|undefined,b:ChapterReport|undefined):Changed[] {
  const left=collect(a);
  const right=collect(b);
  const combined=new Set([...left.keys(),...right.keys()]);
  const result:Changed[]=[];
  for (const key of combined) {
    const earlier=left.get(key) ?? [];
    const later=right.get(key) ?? [];
    const relation=!earlier.length?'only-later':!later.length?'only-earlier':
      earlier.length>1 || later.length>1?'ambiguous':
        earlier[0]!.signature===later[0]!.signature?'stable':'changed';
    result.push({key,earlier,later,relation});
  }
  return result;
}
export function compare(left:IntakeReport,right:IntakeReport):ChapterDelta[] {
  if (!left.show || !right.show || left.show.show!==right.show.show || left.show.revision>=right.show.revision) {
    fail('compare-show','须提供同一巡演的两个按先后排列的版本');
  }
  const a=new Map(left.chapters.map(chapter=>[chapter.name,chapter]));
  const b=new Map(right.chapters.map(chapter=>[chapter.name,chapter]));
  return [...new Set([...a.keys(),...b.keys()])].sort().map(program=>{
    const earlier=a.get(program);
    const later=b.get(program);
    return {program,earlier:earlier?.programDigest ?? null,later:later?.programDigest ?? null,
      trust:{earlier:earlier?.hazards ?? [],later:later?.hazards ?? []},cues:changes(earlier,later)};
  });
}
