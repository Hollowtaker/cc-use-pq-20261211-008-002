import { type CarrierFrame, type ReelSummary, Scanner, type Span } from './transport.js';
import { type CueEvent, event } from '../score/event.js';
import { type Action, Chapter, type ChapterReport, type PairReport } from '../score/timeline.js';
import { DeskError, decode, digest, fail, parse, stable } from '../score/value.js';

type Show=Extract<CueEvent,{kind:'open'}>;
interface Issue extends Span {
  sequence:number|null;
  code:string;
  program:string|null;
}
interface Missing extends Span {
  first:number;
  last:number;
}
export interface IntakeReport {
  medium:ReelSummary;
  show:Show | null;
  complete:boolean;
  operator:string|null;
  expectedSequence:number;
  duplicates:number;
  missing:Missing[];
  issues:Issue[];
  chapters:ChapterReport[];
  pairs:{program:string;groups:PairReport[]}[];
}

export class Intake {
  private show:Show|null=null;
  private operator:string|null=null;
  private readonly chapters = new Map<string,Chapter>();
  private readonly sequences=new Map<number,{key:string;owner:Chapter|null}>();
  private readonly issues:Issue[]=[];
  private readonly missing:Missing[]=[];
  private readonly scanner:Scanner;
  private current:Chapter|null=null;
  private expected=1;
  private priorEnd=0;
  private duplicates=0;
  private readonly issueCap=1024;

  constructor() {
    this.scanner=new Scanner(f=>this.receive(f));
  }
  append(bytes:Buffer):void {this.scanner.push(bytes);}

  finish():IntakeReport {
    const medium=this.scanner.finish();
    if (medium.bytes>this.priorEnd && this.current && !this.current.sealed) this.current.taint('media-gap');
    if (this.current && !this.current.sealed) this.current.taint('missing-end');
    return {medium,show:this.show && structuredClone(this.show),complete:this.operator!==null,
      operator:this.operator,expectedSequence:this.expected,duplicates:this.duplicates,
      missing:this.missing.map(r=>({...r})),issues:this.issues.map(r=>({...r})),
      chapters:[...this.chapters.values()].map(c=>c.view()),
      pairs:[...this.chapters.values()].map(c=>({program:c.name,groups:c.pairReports()}))
        .filter(entry=>entry.groups.length>0)};
  }

  private problem(code:string, origin:Span, sequence:number|null, affected:Chapter|null=this.current):void {
    if (this.issues.length>=this.issueCap) fail('issue-limit','事件异常超出上限');
    this.issues.push({...origin,code,sequence,program:affected?.name ?? null});
    if (affected) affected.taint(code);
  }

  private receive(frame:CarrierFrame):void {
    const {from,until,payload}=frame;
    const span={from,until};
    if (this.current && !this.current.sealed && this.priorEnd<from) this.current.taint('media-gap');
    this.priorEnd=until;
    let row:CueEvent;
    try {
      row=event(parse(decode(payload),true));
    } catch(error) {
      if (!(error instanceof DeskError)) throw error;
      this.problem(error.code,span,null,this.current?.sealed?null:this.current);
      return;
    }
    const key=digest(stable(row));
    const previous=this.sequences.get(row.sequence);
    if (previous) {
      if (previous.key===key) this.duplicates++;
      else {
        const incoming=this.owner(row);
        this.problem('sequence-conflict',span,row.sequence,previous.owner);
        if (incoming!==previous.owner) incoming?.taint('sequence-conflict');
      }
      return;
    }
    if (row.sequence<this.expected) {
      this.problem('late-gap',span,row.sequence,this.owner(row));
      return;
    }
    if (row.sequence>this.expected) {
      this.missing.push({...span,first:this.expected,last:row.sequence-1});
      if (this.current && !this.current.sealed) this.current.taint('sequence-gap');
    }
    this.expected=row.sequence+1;
    this.sequences.set(row.sequence,{key,owner:this.owner(row)});
    try {
      this.apply(row,span);
      if (row.kind==='part') this.sequences.set(row.sequence,{key,owner:this.current});
    } catch(error) {
      if (!(error instanceof DeskError)) throw error;
      this.problem(error.code,span,row.sequence,this.owner(row));
    }
  }

  private owner(row:CueEvent):Chapter|null {
    return 'program' in row?this.chapters.get(row.program) ?? null:null;
  }

  private apply(row:CueEvent,origin:Span):void {
    if (this.operator!==null) fail('closed-show','整场已经封场');
    if (row.kind==='open') {
      if (this.show || row.sequence!==1) fail('open','只接受序号一的首条开场');
      this.show=row;
      return;
    }
    if (!this.show) fail('open','缺少开场声明');
    if (row.kind==='part') {
      if (this.chapters.size>=64) fail('program-limit','节目数量超过上限');
      if (this.chapters.has(row.program)) fail('duplicate-program','节目已经登记');
      if (this.current && !this.current.sealed) this.current.taint('missing-end');
      this.current=new Chapter({event:row,origin},this.show.lanes);
      this.chapters.set(row.program,this.current);
      return;
    }
    if (row.kind==='close') {
      if (this.current && !this.current.sealed) fail('program-open','尚有节目未完成');
      this.operator=row.operator;
      return;
    }
    const chapter=this.owner(row);
    if (!chapter || (row.kind!=='check' && chapter!==this.current)) fail('program','记录不属于当前节目的有效范围');
    if (row.kind==='end') chapter.close({event:row,origin});
    else if (row.kind==='check') chapter.check({event:row,origin});
    else if (row.kind==='pair') chapter.pair({event:row,origin});
    else chapter.add({event:row as Action,origin});
  }
}
