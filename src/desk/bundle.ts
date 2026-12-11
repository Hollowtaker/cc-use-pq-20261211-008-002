import type { IntakeReport } from '../reel/intake.js';
import { checkManifest, manifest, type ReelManifest } from '../reel/manifest.js';
import { array, digest, fail, fields, hex, name, record, stable } from '../score/value.js';
import { handoff, verify, type Handoff } from './handoff.js';
import type { Venue } from './venue.js';

export function bundle(report:IntakeReport, sheet:Venue, declared:ReelManifest, requested:readonly string[]) {
  const validation=checkManifest(report,declared);
  if (!validation.verified) fail('bundle-reel','交接清单和原卷不符，无法出多节目交台件');
  if (!requested.length || new Set(requested).size!==requested.length) fail('bundle-selection','节目列表为空或重复');
  const packs=requested.map(program=>handoff(report,sheet,program));
  const body={format:'cue-bundle/1',manifest:declared,selection:[...requested],packs};
  return {...body,digest:digest(stable(body))};
}

export function verifyBundle(report:IntakeReport, sheet:Venue, input:unknown) {
  const raw=record(input);
  fields(raw,['format','manifest','selection','packs','digest']);
  if (raw.format!=='cue-bundle/1') fail('bundle-format','请提供多节目交台件');
  const {digest:given,...body}=raw;
  if (hex(given)!==digest(stable(body))) fail('bundle-digest','交台汇总摘要有改动');
  const pieces=array(raw.packs,64,p=>p);
  const names=array(raw.selection,64,name);
  if (pieces.length!==names.length) fail('bundle-selection','节目列表与子件数量不同');
  const declared=manifest(raw.manifest);
  if (!checkManifest(report,declared).verified) fail('bundle-reel','原卷与登记单不符');
  const checked:Handoff[]=[];
  for (const [i,piece] of pieces.entries()) {
    const verified=verify(report,sheet,piece);
    if (names[i]!==verified.program) fail('bundle-order','子件节目与选择顺序不符');
    checked.push(verified);
  }
  const expected=bundle(report,sheet,declared,names);
  if (stable(expected)!==stable(raw)) fail('bundle-replay','重放交台汇总不一致');
  return {programmes:checked.map(p=>p.program),source:declared.hash,digest:expected.digest,verified:true};
}
