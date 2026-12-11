import type { IntakeReport } from '../reel/intake.js';
import type { ChapterReport } from '../score/timeline.js';
import { laneHistory } from '../score/limits.js';
import { readiness, type Venue } from './venue.js';
import { digest, fail, stable } from '../score/value.js';

interface Stop {
  program:string;
  from:number;
  until:number;
  status:'ready'|'rehearsal'|'held';
  reasons:string[];
  issueSequences:number[];
}
export interface TourSchedule {
  name:string;
  revision:number;
  stopName:string;
  duration:number;
  stops:Stop[];
  sourceHash:string;
  timelineHash:string;
}

export function schedule(report:IntakeReport, sheet:Venue, separation:number):TourSchedule {
  if (!report.show) fail('show','原卷没有开场声明');
  if (!Number.isInteger(separation) || separation<0 || separation>60000) fail('separation','节目间隔无效');
  let time=0;
  const stops:Stop[]=[];
  for (const chapter of report.chapters) {
    const plan=readiness(report,chapter,sheet);
    const until=time+chapter.duration;
    stops.push({program:chapter.name,from:time,until,status:plan.state,
      reasons:plan.reasons,issueSequences:report.issues.filter(x=>x.program===chapter.name)
        .flatMap(x=>x.sequence===null?[]:[x.sequence])});
    time=until+separation;
  }
  const body={name:report.show.show,revision:report.show.revision,stopName:sheet.venue,
    duration:stops.at(-1)?.until ?? 0,stops,sourceHash:report.medium.sha256};
  return {...body,timelineHash:digest(stable(body))};
}

export function pick(schedule:TourSchedule, at:number) {
  if (!Number.isSafeInteger(at) || at<0 || at>=schedule.duration) fail('tour-time','整场时间不在节目单之内');
  const current=schedule.stops.find(stop=>stop.from<=at && at<stop.until);
  if (current) return {kind:'program' as const,program:current.program,localTime:at-current.from,status:current.status};
  const next=schedule.stops.find(stop=>stop.from>at)!;
  return {kind:'between' as const,until:next.from,next:next.program};
}

export function collectReview(report:IntakeReport, sheet:Venue) {
  return report.chapters.map((chapter:ChapterReport)=>{
    const decision=readiness(report,chapter,sheet);
    return {program:chapter.name,review:chapter.review?.event.reviewer ?? null,decision:decision.state,
      first:chapter.started.from,last:chapter.ended?.until ?? null,
      problems:decision.problems.map(p=>({...p,frame:chapter.actions.find(a=>a.event.sequence===p.sequence)?.origin ?? null})),
      warnings:decision.reasons,usage:laneHistory(report.show?.lanes ?? [],chapter),pairs:chapter.pairs};
  });
}
