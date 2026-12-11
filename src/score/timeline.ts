import type { CueEvent, Lane, PairSlot } from './event.js';
import type { Span } from '../reel/transport.js';
import { digest, fail, stable } from './value.js';

type Cue=Extract<CueEvent,{kind:'cue'}>;
type Pair=Extract<CueEvent,{kind:'pair'}>;
type Hold=Extract<CueEvent,{kind:'hold'}>;
type Release=Extract<CueEvent,{kind:'release'}>;
export type Action=Cue|Hold|Release;

export interface Located<E> {
  event:E;
  origin:Span;
}

export type PairSource=Located<Pair> & {slot:PairSlot};
export interface PairReport {
  group:number;
  state:'adopted'|'waiting'|'revised';
  waitingFor:PairSlot[];
  adoptedAt:number|null;
  sources:PairSource[];
  pending:PairSource[];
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
  pairs:PairReport[];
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

const SLOTS:readonly PairSlot[]=['a','b'];
function body(row:Pair):string {
  const {sequence:_,slot:_slot,group:_group,kind:_kind,program:_program,...rest}=row;
  return stable(rest);
}
interface PairState {
  group:number;
  slots:Map<PairSlot,Located<Pair>>;
  revised:PairSource[];
  adoptedAt:number|null;
}

export class Chapter {
  private readonly actions:Located<Action>[]=[];
  private readonly pairStates=new Map<number,PairState>();
  private pairOrder=0;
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

  private adopt(located:Located<Pair>):void {
    const row=located.event;
    if (this.stopped) fail('held-cue','暂停期间不能安排提示');
    if (!this.laneMap.has(row.lane)) fail('lane','节目使用未登记通道');
    if (row.at<this.lastTick || row.at>=this.start.event.duration) {
      fail('tick','提示时间不在本节目有效顺序内');
    }
    if (row.at+row.fade>this.start.event.duration || (this.lastUntil.get(row.lane) ?? 0)>row.at) {
      fail('transition','渐变越过节目边界或与在途渐变相交');
    }
    this.lastUntil.set(row.lane,row.at+row.fade);
    const {group:_,slot:_slot,...cue}=row;
    this.actions.push({event:{...cue,kind:'cue'},origin:located.origin});
    this.lastTick=row.at;
  }

  pair(located:Located<Pair>):void {
    const row=located.event;
    if (row.group>=row.sequence) fail('pair-group','合提示动作号必须小于记录序号');
    let state=this.pairStates.get(row.group);
    if (state && state.adoptedAt!==null) {
      state.revised.push({event:{...row},origin:{...located.origin},slot:row.slot});
      return;
    }
    if (this.sealed) fail('closed-program','节目已经结束');
    if (!state) {
      if (this.pairStates.size>=1024) fail('pair-limit','合提示组数超过上限');
      state={group:row.group,slots:new Map(),revised:[],adoptedAt:null};
      this.pairStates.set(row.group,state);
    }
    if (state.slots.has(row.slot)) fail('pair-slot','合提示同一路记录重复');
    const other=state.slots.get(row.slot==='a'?'b':'a');
    if (other && this.actions.length>=2048) fail('cue-limit','节目提示超过上限');
    state.slots.set(row.slot,located);
    if (other) {
      if (body(other.event)!==body(row)) {
        state.slots.delete(row.slot);
        fail('pair-mismatch','合提示两路读数不一致');
      }
      try {
        const first=state.slots.get('a')!;
        const second=state.slots.get('b')!;
        this.adopt(first.event.sequence<=second.event.sequence?first:second);
      } catch(error) {
        state.slots.delete(row.slot);
        throw error;
      }
      state.adoptedAt=this.pairOrder++;
    }
    this.lastSequence=row.sequence;
  }

  pairReports():PairReport[] {
    return [...this.pairStates.values()].map(state=>{
      const sources:PairSource[]=SLOTS.flatMap(slot=>{
        const found=state.slots.get(slot);
        return found?[{event:{...found.event},origin:{...found.origin},slot}]:[];
      });
      const adopted=state.adoptedAt!==null;
      return {group:state.group,
        state:adopted?state.revised.length?'revised':'adopted':'waiting',
        waitingFor:adopted?[]:SLOTS.filter(slot=>!state.slots.has(slot)),
        adoptedAt:state.adoptedAt,sources,pending:state.revised.map(r=>({event:{...r.event},origin:{...r.origin},slot:r.slot}))};
    });
  }

  close(located:Located<Extract<CueEvent,{kind:'end'}>>):void {
    if (this.sealed) fail('closed-program','节目已经结束');
    if (this.stopped) this.taint('held-at-end');
    if (this.pairReports().some(p=>p.state==='waiting')) this.taint('pair-incomplete');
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
      actions:structuredClone(this.actions),pairs:this.pairReports(),
      review:structuredClone(this.currentReview),hazards:[...this.hazards]};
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
