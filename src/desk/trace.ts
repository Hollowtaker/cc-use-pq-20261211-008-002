import type { IntakeReport } from '../reel/intake.js';
import type { Span } from '../reel/transport.js';
import { fail } from '../score/value.js';
import { chapterOf } from './handoff.js';

interface SourceItem extends Span {
  kind:'start'|'end'|'cue'|'hold'|'release'|'review'|'pair';
  sequence:number|null;
}
interface Overlap {
  left:SourceItem;
  right:SourceItem;
  from:number;
  until:number;
}
export function trace(report:IntakeReport, program:string) {
  const chapter=chapterOf(report,program);
  const rows:SourceItem[]=[{...chapter.started,kind:'start',sequence:chapter.firstSequence}];
  for (const action of chapter.actions) {
    rows.push({...action.origin,kind:action.event.kind,sequence:action.event.sequence});
  }
  for (const pair of chapter.pairs) {
    for (const source of [...pair.sources,...pair.pending]) {
      rows.push({...source.origin,kind:'pair',sequence:source.event.sequence});
    }
  }
  if (chapter.ended) rows.push({...chapter.ended,kind:'end',sequence:null});
  if (chapter.review) rows.push({...chapter.review.origin,kind:'review',sequence:chapter.review.event.sequence});
  const issues=report.issues.filter(i=>i.program===program);
  return {program,rows,issues,hazards:chapter.hazards,pairs:chapter.pairs};
}
export function covering(report:IntakeReport, program:string, from:number, until:number) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(until) || from<0 ||
      until<=from || until>report.medium.bytes) fail('find-range','要求原卷的非空区间');
  const evidence=trace(report,program);
  const selected=evidence.rows.filter(row=>row.from<until && row.until>from);
  const faults=report.medium.faults.filter(row=>row.from<until && row.until>from);
  const overlaps:Overlap[]=[];
  for (let i=1;i<selected.length;i++) {
    const left=selected[i-1]!;
    const right=selected[i]!;
    if (left.until>right.from) overlaps.push({left,right,from:right.from,until:Math.min(left.until,right.until)});
  }
  return {program,range:{from,until},selected,faults,
    issues:evidence.issues.filter(row=>row.from<until && row.until>from),overlaps};
}
