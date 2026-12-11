import { event } from '../score/event.js';
import { decode, fail, parse } from '../score/value.js';
import { MAX_REEL, pack } from './transport.js';

const LINE_LIMIT=8192;
const FRAME_LIMIT=16384;

export class RowEncoder {
  private readonly row=Buffer.alloc(LINE_LIMIT);
  private used=0;
  private frames=0;
  private bytes=0;
  private ended=false;
  private failed=false;

  constructor(private readonly emit:(data:Buffer)=>void) {}

  append(chunk:Buffer):void {
    if (this.ended || this.failed) fail('row-closed','事件编码器已经结束');
    try {
      let start=0;
      while (start<chunk.length) {
        const next=chunk.indexOf(0x0a,start);
        const until=next<0?chunk.length:next;
        const length=until-start;
        if (this.used+length>LINE_LIMIT) fail('row-size','事件行过长，第 '+(this.frames+1)+' 行');
        chunk.copy(this.row,this.used,start,until);
        this.used+=length;
        if (next<0) break;
        this.encode();
        start=next+1;
      }
    } catch(error) {
      this.failed=true;
      throw error;
    }
  }

  finish() {
    if (this.ended || this.failed) fail('row-closed','事件编码器已经结束');
    this.ended=true;
    if (this.used) this.encode();
    if (!this.frames) fail('rows','事件资料为空');
    return {frames:this.frames,bytes:this.bytes};
  }

  private encode():void {
    if (!this.used) fail('empty-event','事件资料含空行，第 '+(this.frames+1)+' 行');
    if (this.frames===FRAME_LIMIT) fail('row-count','事件数量超过接受上限');
    let data:Buffer;
    try {
      const slice=this.row.subarray(0,this.used);
      const value=decode(slice);
      data=pack(event(parse(value)));
    } catch(error) {
      return fail('event-row','第 '+(this.frames+1)+' 行 '+String(error));
    }
    if (this.bytes+data.length>MAX_REEL) fail('reel-size','编码后超过采集卷上限');
    this.emit(data);
    this.bytes+=data.length;
    this.frames++;
    this.used=0;
  }
}
