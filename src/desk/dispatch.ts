import { bundle, verifyBundle } from './bundle.js';
import { declare, manifest } from '../reel/manifest.js';
import { callSheet, atBooking, tourReview } from './call-sheet.js';
import { handoverPlan, selection } from './handover-plan.js';
import { venue } from './venue.js';
import { atomicNew, readJson, readReel, PACKET_LIMIT } from '../io/store.js';
import { damage } from '../reel/forensics.js';
import { fail, integer, name } from '../score/value.js';

export const supplement = {
  declare:'REEL.tcd MANIFEST.json',
  bundle:'REEL.tcd VENUE.json MANIFEST.json OUTPUT.json PROGRAM ...',
  'verify-bundle':'REEL.tcd VENUE.json BUNDLE.json',
  damage:'REEL.tcd [FROM UNTIL]',
  pairs:'REEL.tcd [PROGRAM]',
  calls:'REEL.tcd VENUE.json CALLS.json [MILLISECOND]',
  handover:'REEL.tcd OLD-VENUE.json NEW-VENUE.json SELECTION.json',
};

function index(value:string,width:number):number {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) fail('usage','位置应为非负整数');
  return integer(Number(value),0,width);
}
function size(args:string[],...allowed:number[]):void {
  if (!allowed.includes(args.length) || args.some(word=>word.startsWith('--'))) {
    fail('usage','提供的参数与命令不符');
  }
}
export async function supplemental(command:string,args:string[]):Promise<unknown> {
  const [file,a,b,c,...programmes]=args;
  if (command==='declare') {
    size(args,2);
    const document=declare(await readReel(file!));
    await atomicNew(a!,JSON.stringify(document,null,2)+'\n');
    return {programmes:document.contents.length,sha256:document.hash};
  }
  if (command==='bundle') {
    size(args,...Array.from({length:64},(_,index)=>index+5));
    const [report,venueInput,source]=await Promise.all([readReel(file!),readJson(a!,262144),readJson(b!,262144)]);
    const document=bundle(report,venue(venueInput),manifest(source),programmes.map(name));
    const data=JSON.stringify(document,null,2)+'\n';
    if (Buffer.byteLength(data)>PACKET_LIMIT) fail('packet-size','多节目交台件过大');
    await atomicNew(c!,data);
    return {programmes:document.selection,digest:document.digest};
  }
  if (command==='verify-bundle') {
    size(args,3);
    const [report,venueInput,document]=await Promise.all([readReel(file!),readJson(a!,262144),readJson(b!,PACKET_LIMIT)]);
    return verifyBundle(report,venue(venueInput),document);
  }
  if (command==='damage') {
    size(args,1,3);
    const reel=await readReel(file!);
    if (a!==undefined) return damage(reel,index(a,reel.medium.bytes),index(b!,reel.medium.bytes));
    return damage(reel);
  }
  if (command==='pairs') {
    size(args,1,2);
    const reel=await readReel(file!);
    if (a===undefined) return {pairs:reel.pairs};
    const wanted=name(a);
    const found=reel.pairs.find(entry=>entry.program===wanted);
    if (!found) {
      if (!reel.chapters.some(ch=>ch.name===wanted)) fail('program-name','原卷未收录该节目');
      return {program:wanted,groups:[]};
    }
    return found;
  }
  if (command==='calls') {
    size(args,3,4);
    const report=await readReel(file!);
    const sheet=venue(await readJson(a!,262144));
    const calls=callSheet(await readJson(b!,262144));
    if (c===undefined) return tourReview(report,sheet,calls);
    return atBooking(report,sheet,calls,index(c,Number.MAX_SAFE_INTEGER));
  }
  if (command==='handover') {
    size(args,4);
    const [report,oldVenue,newVenue,pick]=await Promise.all([
      readReel(file!),readJson(a!,262144),readJson(b!,262144),readJson(c!,262144),
    ]);
    return handoverPlan(report,venue(oldVenue),venue(newVenue),selection(pick));
  }
  return fail('usage','未登记的辅助命令');
}
