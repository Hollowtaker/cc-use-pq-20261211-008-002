import {createHash} from 'node:crypto';

export class DeskError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DeskError';
  }
}
export function fail(code: string, message: string): never {
  throw new DeskError(code,message);
}
export function record(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('shape','对象字段格式错误');
  return value as Record<string,unknown>;
}
export function fields(value: Record<string,unknown>, expected: readonly string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some(k=>!Object.hasOwn(value,k))) {
    fail('shape','字段与协议不匹配');
  }
}
export function integer(n: unknown, min: number, max: number): number {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) fail('range','数值越界');
  return n;
}
export function name(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(value)) fail('name','无效标识');
  return value;
}
export function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value)>max ||
      Buffer.from(value).toString()!==value || value.includes('\0')) fail('text','文字字段无效');
  return value;
}
export function enumValue<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) fail('choice','不支持的字段值');
  return value as T;
}
export function array<T>(value: unknown, cap: number, parser:(v:unknown)=>T): T[] {
  if (!Array.isArray(value) || value.length > cap) fail('array','列表格式无效或超过上限');
  return value.map(parser);
}
export function stable(value: unknown, depth=0): string {
  if (depth>32) fail("depth","资料层级超过上限");
  if (value===null || typeof value==='string' || typeof value==='boolean' ||
      (typeof value==='number' && Number.isSafeInteger(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return '['+value.map(item=>stable(item,depth+1)).join(',')+']';
  const v=record(value);
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k],depth+1)).join(',')+'}';
}
export function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}
export function hex(value:unknown):string {
  if (typeof value!=='string' || !/^[a-f0-9]{64}$/.test(value)) fail('digest','摘要格式错误');
  return value;
}
export function decode(bytes: Buffer): string {
  try {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch {return fail('utf8','原件文字无效');}
}
export function parse(raw:string,canonical=false):unknown {
  let result:unknown;
  try {result=JSON.parse(raw);}
  catch {return fail('json','JSON 资料不完整或结构无效');}
  if (canonical && stable(result)!==raw) fail('canonical','记录文字不符合唯一编码');
  return result;
}
