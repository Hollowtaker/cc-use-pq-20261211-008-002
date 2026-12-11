import { parseArgs } from 'node:util';
import { supplement, supplemental } from './desk/dispatch.js';
import { compare } from './desk/compare.js';
import { chapterOf, handoff, verify } from './desk/handoff.js';
import { collectReview, pick, schedule } from './desk/route.js';
import { covering, trace } from './desk/trace.js';
import { projectVenue, venue } from './desk/venue.js';
import { atomicNew, encodeReel, PACKET_LIMIT, readJson, readReel, readWindow } from './io/store.js';
import { DeskError, digest, fail, integer, name } from './score/value.js';

const commands={
  encode:'RECORDS.jsonl OUTPUT.tcd',
  inspect:'REEL.tcd [--chunk N]',
  compare:'OLD.tcd NEW.tcd [--chunk N]',
  review:'REEL.tcd VENUE.json [--chunk N]',
  trace:'REEL.tcd PROGRAM [--from N --until N]',
  excerpt:'REEL.tcd --from N --until N',
  preview:'REEL.tcd VENUE.json PROGRAM --at MS',
  schedule:'REEL.tcd VENUE.json [--gap MS] [--at MS]',
  issue:'REEL.tcd VENUE.json PROGRAM OUTPUT.json',
  verify:'REEL.tcd VENUE.json PACKET.json',
};
type Command=keyof typeof commands;
function requirePaths(positions:string[],n:number):void {
  if (positions.length!==n || positions.some(x=>x==='' || x.startsWith('--'))) fail('usage','路径参数不符合命令要求');
}
function option(value:string|undefined, min:number,max:number):number {
  if (!value || !/^(0|[1-9][0-9]*)$/.test(value)) fail('usage','选项需要合法整数');
  return integer(Number(value),min,max);
}
function show(value:unknown):void {
  process.stdout.write(JSON.stringify(value,null,2)+'\n');
}

async function main(argv:string[]):Promise<void> {
  const [requested,...arguments_]=argv;
  if (requested==='--help' && !arguments_.length) {
    process.stdout.write(Object.entries({...commands,...supplement}).map(([cmd,usage])=>'node dist/src/cli.js '+cmd+' '+usage).join('\n')+'\n');
    return;
  }
  if (requested && Object.hasOwn(supplement,requested)) {
    show(await supplemental(requested,arguments_));
    return;
  }
  if (!requested || !Object.hasOwn(commands,requested)) fail('usage','请提供有效命令，或用 --help 查看');
  const command=requested as Command;
  let parsed:ReturnType<typeof parseArgs>;
  try {
    parsed=parseArgs({args:arguments_,allowPositionals:true,strict:true,tokens:true,options:{
      chunk:{type:'string'},at:{type:'string'},gap:{type:'string'},from:{type:'string'},until:{type:'string'},
    }});
  } catch {return fail('usage','命令选项无法识别');}
  const {positionals,values,tokens}=parsed;
  const seen=new Set<string>();
  for (const token of tokens ?? []) {
    if (token.kind==='option') {
      if (seen.has(token.name)) fail('usage','重复命令选项');
      seen.add(token.name);
    }
  }
  const allowed:Record<Command,string[]>={
    encode:[],inspect:['chunk'],compare:['chunk'],review:['chunk'],trace:['from','until','chunk'],
    excerpt:['from','until'],preview:['at','chunk'],schedule:['gap','at','chunk'],issue:['chunk'],verify:['chunk'],
  };
  if (Object.keys(values).some(flag=>!allowed[command].includes(flag))) fail('usage','此命令不支持该选项');
  const count:Record<Command,number>={encode:2,inspect:1,compare:2,review:2,trace:2,excerpt:1,preview:3,schedule:2,issue:4,verify:3};
  requirePaths(positionals,count[command]);
  const [first,second,third,fourth]=positionals;
  const get=(key:string):string|undefined=>typeof values[key]==='string'?values[key]:undefined;
  const width=get('chunk')?option(get('chunk'),1,65536):4096;
  if (command==='encode') {
    show(await encodeReel(first!,second!));
    return;
  }
  if (command==='excerpt') {
    const from=option(get('from'),0,8*1024*1024-1);
    const until=option(get('until'),from+1,8*1024*1024);
    const bytes=await readWindow(first!,from,until);
    show({from,until,sha256:digest(bytes),hex:bytes.toString('hex')});
    return;
  }
  const report=await readReel(first!,width);
  if (command==='inspect') {
    show(report);
    return;
  }
  if (command==='compare') {
    show(compare(report,await readReel(second!,width)));
    return;
  }
  if (command==='trace') {
    if (get('from') || get('until')) {
      const from=option(get('from'),0,8*1024*1024-1);
      show(covering(report,name(second),from,option(get('until'),from+1,8*1024*1024)));
    } else show(trace(report,name(second)));
    return;
  }
  const sheet=venue(await readJson(second!,262144));
  if (command==='review') {
    show(collectReview(report,sheet));
  } else if (command==='preview') {
    const chapter=chapterOf(report,name(third));
    show(projectVenue(report,chapter,sheet,option(get('at'),0,chapter.duration)));
  } else if (command==='schedule') {
    const result=schedule(report,sheet,get('gap')?option(get('gap'),0,60000):0);
    show(get('at')?pick(result,option(get('at'),0,Number.MAX_SAFE_INTEGER)):result);
  } else if (command==='issue') {
    const packet=handoff(report,sheet,name(third));
    const contents=JSON.stringify(packet,null,2)+'\n';
    if (Buffer.byteLength(contents)>PACKET_LIMIT) fail('packet-size','交台件过大');
    await atomicNew(fourth!,contents);
    show({program:packet.program,digest:packet.digest});
  } else {
    const packet=verify(report,sheet,await readJson(third!,PACKET_LIMIT));
    show({verified:true,program:packet.program,digest:packet.digest});
  }
}

try {await main(process.argv.slice(2));}
catch(error) {
  const code=error instanceof DeskError?error.code:(error as NodeJS.ErrnoException).code ?? 'hard-error';
  process.stderr.write(JSON.stringify({code,message:error instanceof Error?error.message:String(error)})+'\n');
  process.exitCode=code==='usage'?2:1;
}
