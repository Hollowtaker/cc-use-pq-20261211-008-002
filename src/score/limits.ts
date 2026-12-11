import type { ChapterReport } from './timeline.js';
import type { Lane } from './event.js';

export interface LaneHistory {
  lane:string;
  category:Lane['category'];
  used:number;
  lowest:number;
  greatest:number;
  transitionMs:number;
  interruptionCount:number;
  firstSequence:number|null;
  lastSequence:number|null;
}
export function laneHistory(lanes:readonly Lane[],chapter:ChapterReport):LaneHistory[] {
  const all=new Map(lanes.map(l=>[l.id,{
    lane:l.id,category:l.category,used:0,lowest:l.safe,greatest:l.safe,
    transitionMs:0,interruptionCount:0,firstSequence:null,lastSequence:null,
  } as LaneHistory]));
  const pending=new Map<string,number>();
  for (const row of chapter.actions) {
    const e=row.event;
    if (e.kind==='hold') {
      for (const [lane,until] of pending) {
        if (until>e.at) {
          const stats=all.get(lane)!;
          stats.transitionMs-=until-e.at;
          stats.interruptionCount++;
        }
      }
      pending.clear();
    } else if (e.kind==='cue') {
      const stats=all.get(e.lane)!;
      stats.used++;
      stats.lowest=Math.min(stats.lowest,e.level);
      stats.greatest=Math.max(stats.greatest,e.level);
      stats.firstSequence ??= e.sequence;
      stats.lastSequence=e.sequence;
      stats.transitionMs+=e.fade;
      pending.set(e.lane,e.at+e.fade);
    }
  }
  return [...all.values()];
}
