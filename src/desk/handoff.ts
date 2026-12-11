import type { IntakeReport } from '../reel/intake.js';
import type { ChapterReport } from '../score/timeline.js';
import { digest, fail, fields, hex, integer, name, record, stable } from '../score/value.js';
import { readiness, type Venue, venueDigest } from './venue.js';

function chapterOf(report:IntakeReport, program:string):ChapterReport {
  const chapter=report.chapters.find(c=>c.name===program);
  if (!chapter) fail('program-name','原卷未收录该节目');
  return chapter;
}
export {chapterOf};

export function handoff(report:IntakeReport, sheet:Venue, program:string) {
  const chapter=chapterOf(report,program);
  const plan=readiness(report,chapter,sheet);
  if (plan.state!=='ready' || !report.show || !chapter.review || !chapter.ended) {
    fail('handoff-blocked',stable({state:plan.state,reasons:plan.reasons,venueIssues:plan.problems}));
  }
  const packet={
    format:'tour-cue-handoff/1',
    show:report.show.show,
    revision:report.show.revision,
    program,
    duration:chapter.duration,
    source:{sha256:report.medium.sha256,bytes:report.medium.bytes},
    venue:{name:sheet.venue,revision:sheet.revision,digest:venueDigest(sheet)},
    chapter:{digest:chapter.programDigest,started:chapter.started,ended:chapter.ended,
      ordinals:[chapter.firstSequence,chapter.lastSequence]},
    review:chapter.review,
    assignments:plan.assignments,
    actions:chapter.actions,
  };
  return {...packet,digest:digest(stable(packet))};
}
export type Handoff=ReturnType<typeof handoff>;

export function handoffIndex(raw:unknown) {
  const p=record(raw);
  fields(p,['format','show','revision','program','duration','source','venue','chapter','review','assignments','actions','digest']);
  if (p.format!=='tour-cue-handoff/1') fail('packet-format','无法读取该交台件');
  const {digest:provided,...body}=p;
  if (digest(stable(body))!==hex(provided)) fail('packet-digest','交台件内容不符合摘要');
  const source=record(p.source);
  fields(source,['sha256','bytes']);
  const venue=record(p.venue);
  fields(venue,['name','revision','digest']);
  return {program:name(p.program),bytes:integer(source.bytes,1,8*1024*1024),sourceHash:hex(source.sha256),
    venueHash:hex(venue.digest)};
}

export function verify(report:IntakeReport, sheet:Venue, raw:unknown):Handoff {
  const index=handoffIndex(raw);
  if (report.medium.bytes!==index.bytes || report.medium.sha256!==index.sourceHash) fail('source-changed','采集卷不对应原交台件');
  if (venueDigest(sheet)!==index.venueHash) fail('venue-changed','不属于原来的场地资料');
  const expected=handoff(report,sheet,index.program);
  if (stable(expected)!==stable(raw)) fail('packet-replay','按原件重放后交台证据不同');
  return expected;
}
