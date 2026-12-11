import type { IntakeReport } from './intake.js';
import type { Span } from './transport.js';
import { integer } from '../score/value.js';

interface Box extends Span {
  category:'medium'|'event';
  reason:string;
  program:string|null;
}
interface EvidenceSection extends Span {
  programme:string;
  damage:Box[];
  confirmed:number;
  status:'clean'|'held';
}
function intersects(a:Span,b:Span):boolean {
  return a.from<b.until && b.from<a.until;
}
function byOffset(a:Span,b:Span):number {
  return a.from-b.from || a.until-b.until;
}

export function damage(report:IntakeReport,from=0,until=report.medium.bytes) {
  integer(from,0,report.medium.bytes);
  integer(until,from,report.medium.bytes);
  const view={from,until};
  const faults:Box[]=report.medium.faults.map(f=>({
    from:f.from,until:f.until,category:'medium',reason:f.kind,program:null,
  }));
  const issues:Box[]=report.issues.map(i=>({
    from:i.from,until:i.until,category:'event',reason:i.code,program:i.program,
  }));
  const boxes=[...faults,...issues].filter(b=>intersects(b,view)).sort(byOffset);
  const sections:EvidenceSection[]=[];
  const assigned=new Set<Box>();
  for (const [i,ch] of report.chapters.entries()) {
    const start=ch.started.from;
    const next=report.chapters[i+1];
    const end=ch.ended?.until ?? next?.started.from ?? report.medium.bytes;
    const span={from:start,until:end};
    if (!intersects(span,view)) continue;
    const local=boxes.filter(b=>b.program===ch.name || (!b.program && intersects(b,span)));
    for (const box of local) assigned.add(box);
    sections.push({...span,programme:ch.name,damage:local,confirmed:ch.actions.length,status:ch.hazards.length?'held':'clean'});
  }
  const unassigned=boxes.filter(b=>!assigned.has(b));
  return {range:view,sha256:report.medium.sha256,sections,unassigned,
    missing:report.missing.filter(m=>intersects(m,view)),pairs:report.pairs};
}
