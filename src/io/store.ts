import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Intake } from '../reel/intake.js';
import { MAX_REEL } from '../reel/transport.js';
import { RowEncoder } from '../reel/rows.js';
import { decode, fail, integer, parse } from '../score/value.js';

const CHUNK=65536;
export const TEXT_LIMIT=8*1024*1024;
export const PACKET_LIMIT=8*1024*1024;

async function consume<T>(path:string, cap:number, width:number, sink:(data:Buffer)=>void, finish:()=>T):Promise<T> {
  integer(width,1,CHUNK);
  const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const start=await fd.stat({bigint:true});
    if (!start.isFile()) fail('file-type','只接收普通文件');
    if (start.size>BigInt(cap)) fail('file-size','输入文件超过上限');
    const size=Number(start.size);
    const bytes=Buffer.allocUnsafe(width);
    let at=0;
    while (at<size) {
      const {bytesRead}=await fd.read(bytes,0,Math.min(width,size-at),at);
      if (!bytesRead) fail('file-changed','读取过程中输入被截短');
      sink(bytes.subarray(0,bytesRead));
      at+=bytesRead;
    }
    const final=await fd.stat({bigint:true});
    if (final.size!==start.size || final.mtimeNs!==start.mtimeNs || final.ctimeNs!==start.ctimeNs) {
      fail('file-changed','输入在读取期间被修改');
    }
    return finish();
  } finally {
    await fd.close();
  }
}

export async function readReel(path:string,width=4096) {
  const desk=new Intake();
  return consume(path,MAX_REEL,width,chunk=>desk.append(chunk),()=>desk.finish());
}
export async function readJson(path:string,cap=TEXT_LIMIT):Promise<unknown> {
  const chunks:Buffer[]=[];
  return consume(path,cap,CHUNK,b=>chunks.push(Buffer.from(b)),()=>parse(decode(Buffer.concat(chunks))));
}
export async function readWindow(path:string,from:number,until:number) {
  const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const stat=await fd.stat({bigint:true});
    if (!stat.isFile()) fail('file-type','原件必须是普通文件');
    integer(from,0,MAX_REEL-1);
    integer(until,from+1,Math.min(MAX_REEL,Number(stat.size),from+65536));
    const output=Buffer.allocUnsafe(until-from);
    let read=0;
    while (read<output.length) {
      const block=await fd.read(output,read,output.length-read,from+read);
      if (!block.bytesRead) fail('file-changed','读取原件范围失败');
      read+=block.bytesRead;
    }
    const after=await fd.stat({bigint:true});
    if (stat.ctimeNs!==after.ctimeNs || stat.size!==after.size) fail('file-changed','原件在回查时被修改');
    return output;
  } finally {
    await fd.close();
  }
}

export async function atomicNew(path:string,data:Buffer|string):Promise<void> {
  const dir=dirname(path);
  const scratch=join(dir,'.'+basename(path)+'.'+randomUUID()+'.tmp');
  const fd=await open(scratch,'wx',0o600);
  try {
    try {
      await fd.writeFile(data);
      await fd.sync();
    } finally {await fd.close();}
    try {await link(scratch,path);}
    catch(error) {
      if ((error as NodeJS.ErrnoException).code==='EEXIST') fail('exists','交付路径已有文件');
      throw error;
    }
  } finally {await unlink(scratch);}
}

export async function encodeReel(rowsPath:string,outputPath:string) {
  const frames:Buffer[]=[];
  const encoder=new RowEncoder(data=>frames.push(data));
  const result=await consume(rowsPath,TEXT_LIMIT,CHUNK,data=>encoder.append(data),()=>encoder.finish());
  await atomicNew(outputPath,Buffer.concat(frames,result.bytes));
  return result;
}
