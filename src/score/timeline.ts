import type { CueEvent, Lane } from './event.js';
import type { Span } from '../reel/transport.js';
import { digest, fail, stable } from './value.js';

type Cue=Extract<CueEvent,{kind:'cue'}>;
type Hold=Extract<CueEvent,{kind:'hold'}>;
type Release=Extract<CueEvent,{kind:'release'}>;
export type Action=Cue|Hold|Release;

export interface Located<E> {
  event:E;
  origin:Span;
}

export interface ChapterReport {
  name:string;
  duration:number;
  programDigest:string | null;
  started:Span;
  ended:Span | null;
  firstSequence:number;
  lastSequence:number;
  actions:Located<Action>[];
  review:Located<Extract<CueEvent,{kind:'check'}>> | null;
  hazards:string[];
}

interface Segment {
  lane:string;
  from:number;
  until:number;
  initial:number;
  target:number;
  evidence:Span;
}
export interface Simulation {
  at:number;
  onHold:boolean;
  output:{lane:string;level:number}[];
  applied:{sequence:number;action:Action['kind'];at:number}[];
  evidence:Span[];
}

function level(seg:Segment, at:number):number {
  if (at>=seg.until || seg.until===seg.from) return seg.target;
  return seg.initial+Math.trunc((seg.target-seg.initial)*(at-seg.from)/(seg.until-seg.from));
}

export class Chapter {
  private readonly actions:Located<Action>[]=[];
  private readonly laneMap:Map<string,Lane>;
  private readonly lastUntil=new Map<string,number>();
  private savedEnd:Span|null=null;
  private currentReview:ChapterReport['review']=null;
  private lastTick=0;
  private lastSequence:number;
  private stopped=false;
  private readonly hazards=new Set<string>();

  constructor(
    readonly start: Located<Extract<CueEvent,{kind:'part'}>>,
    lanes: readonly Lane[],
  ) {
    this.laneMap=new Map(lanes.map(l=>[l.id,l]));
    this.lastSequence=start.event.sequence;
  }

  get name():string {return this.start.event.program;}
  get sealed():boolean {return this.savedEnd!==null;}

  taint(reason:string):void {this.hazards.add(reason);}

  add(located:Located<Action>):void {
    const row=located.event;
    if (this.sealed) fail('closed-program','节目已经结束');
    if (this.actions.length>=2048) fail('cue-limit','节目提示超过上限');
    if (row.at<this.lastTick || row.at>=this.start.event.duration) fail('tick','提示时间不在本节目有效顺序内');

    if (row.kind==='hold') {
      if (this.stopped) fail('hold','已经处在停台状态');
      this.lastUntil.clear();
      this.stopped=true;
    } else if (row.kind==='release') {
      if (!this.stopped) fail('release','没有处于等待恢复的停台');
      this.stopped=false;
    } else {
      if (this.stopped) fail('held-cue','暂停期间不能安排提示');
      if (!this.laneMap.has(row.lane)) fail('lane','节目使用未登记通道');
      if (row.at+row.fade>this.start.event.duration || (this.lastUntil.get(row.lane) ?? 0)>row.at) {
        fail('transition','渐变越过节目边界或与在途渐变相交');
      }
      this.lastUntil.set(row.lane,row.at+row.fade);
    }
    this.actions.push(located);
    this.lastTick=row.at;
    this.lastSequence=row.sequence;
  }

  close(located:Located<Extract<CueEvent,{kind:'end'}>>):void {
    if (this.sealed) fail('closed-program','节目已经结束');
    if (this.stopped) this.taint('held-at-end');
    this.savedEnd=located.origin;
    this.lastSequence=located.event.sequence;
  }

  check(review:NonNullable<ChapterReport['review']>):void {
    if (!this.sealed || review.event.digest!==this.programDigest()) fail('review-target','核对对象不是这份节目');
    if (this.currentReview) fail('review-repeat','节目已经有核对记录');
    this.currentReview=review;
    this.lastSequence=review.event.sequence;
  }

  private programDigest():string {
    return digest(stable({program:this.name,duration:this.start.event.duration,
      lanes:[...this.laneMap.values()],actions:this.actions.map(a=>a.event)}));
  }

  view():ChapterReport {
    return {name:this.name,duration:this.start.event.duration,programDigest:this.sealed?this.programDigest():null,
      started:{...this.start.origin},ended:this.savedEnd && {...this.savedEnd},
      firstSequence:this.start.event.sequence,lastSequence:this.lastSequence,
      actions:structuredClone(this.actions),review:structuredClone(this.currentReview),hazards:[...this.hazards]};
  }
}

export function simulate(lanes:readonly Lane[], chapter:ChapterReport, at:number):Simulation {
  if (!Number.isSafeInteger(at) || at<0 || at>chapter.duration) fail('seek','查询时间超过节目边界');
  const byLane=new Map(lanes.map(l=>[l.id,l]));
  const fades=new Map<string,Segment>();
  const evidence:Span[]=[];
  const applied:Simulation['applied']=[];
  let onHold=false;
  if (chapter.hazards.length || !chapter.ended) onHold=true;
  else for (const {event:row,origin} of chapter.actions) {
    if (row.at>at) break;
    applied.push({sequence:row.sequence,action:row.kind,at:row.at});
    evidence.push(origin);
    if (row.kind==='hold') {
      fades.clear();
      onHold=true;
    } else if (row.kind==='release') {
      onHold=false;
    } else if (!onHold) {
      const previous=fades.get(row.lane);
      const safe=byLane.get(row.lane)!.safe;
      fades.set(row.lane,{lane:row.lane,from:row.at,until:row.at+row.fade,
        initial:previous?level(previous,row.at):safe,target:row.level,evidence:origin});
    }
  }
  return {at,onHold,applied,evidence,output:lanes.map(l=>{
    const current=fades.get(l.id);
    return {lane:l.id,level:current && !onHold?level(current,at):l.safe};
  })};
}
