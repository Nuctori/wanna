import {InputError,type Snapshot} from './types.js';
import type {EvaluationReport} from './engine.js';
import type {observeUnity} from './unity.js';
import {sort} from './workspace.js';

type Event=ReturnType<typeof observeUnity>['events'][number];
export interface Baseline {
 schemaVersion:'1.0'; project:string; root:string; profile:string; revision:string;
 subjects:{id:string;digest:string;path?:string}[];
 coverage:{fileInventoryStatus:'complete'|'partial'|'unknown';observationStatus:'complete'|'partial'|'unknown';reasons:string[]};
 unity?:{events:Event[]};
}
const obj=(x:unknown):Record<string,unknown>=>{
 if(!x||typeof x!=='object'||Array.isArray(x))throw new InputError('expected comparison object');return x as Record<string,unknown>;
};
const text=(x:unknown):string=>{if(typeof x!=='string'||!x||x.length>4096)throw new InputError('invalid comparison string');return x;};
function rows(x:unknown){if(!Array.isArray(x)||x.length>100000)throw new InputError('invalid or oversized comparison list');return x.map(obj);}
function identity(x:unknown){const s=text(x);if(!/^@[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+$/.test(s))throw new InputError('invalid comparison reference');return s;}
function map<T extends {id:string}>(values:T[]){const result=new Map<string,T>();for(const row of values){if(result.has(row.id))throw new InputError('duplicate comparison reference');result.set(row.id,row);}return result;}
function isCoverageStatus(value:unknown):value is Baseline['coverage']['observationStatus']{
 return value==='complete'||value==='partial'||value==='unknown';
}
export function readBaseline(value:unknown,current:Baseline):Baseline{
 const b=obj(value);
 for(const key of ['schemaVersion','project','root','profile'] as const)if(b[key]!==current[key])throw new InputError(`comparison ${key} does not match current scan`);
 const subjects=rows(b.subjects).map(s=>({id:identity(s.id),digest:text(s.digest),...(s.path===undefined?{}:{path:text(s.path)})}));
 const c=b.coverage===undefined?undefined:obj(b.coverage);
 let coverage:Baseline['coverage']={fileInventoryStatus:'unknown',observationStatus:'unknown',reasons:['prior_coverage_not_recorded']};
 if(c){
  const {observationStatus,fileInventoryStatus='unknown',reasons}=c;
  if(!isCoverageStatus(observationStatus)||!Array.isArray(reasons)||reasons.length>1000)throw new InputError('invalid comparison coverage');
  if(!isCoverageStatus(fileInventoryStatus))throw new InputError('invalid comparison file coverage');
  coverage={fileInventoryStatus,observationStatus,reasons:reasons.map(text)};
 }
 const index=map(subjects);
 if((b.unity!==undefined)!==(current.unity!==undefined))throw new InputError('comparison observation mode does not match current scan');
 const events=b.unity===undefined?undefined:rows(obj(b.unity).events).map(e=>{
   const id=identity(e.id), digest=text(e.digest);
   if(!id.startsWith('@unity.')||index.get(id)?.digest!==digest||e.evidence!=='static'||e.binding!=='unverified'||!Number.isSafeInteger(e.line)||Number(e.line)<1)throw new InputError('invalid static observation in comparison');
   const state=e.callState;if(state!==undefined&&(!Number.isSafeInteger(state)||Number(state)<0))throw new InputError('invalid observation call state');
   return {id,digest,path:text(e.path),method:text(e.method),targetType:text(e.targetType),line:Number(e.line),...(e.targetFileId===undefined?{}:{targetFileId:text(e.targetFileId)}),...(e.targetGuid===undefined?{}:{targetGuid:text(e.targetGuid)}),...(state===undefined?{}:{callState:Number(state)}),evidence:'static' as const,binding:'unverified' as const};
 });
 if(events)map(events);
 return {...current,revision:text(b.revision),subjects,coverage,unity:events?{events}:undefined};
}
export function makeBaseline(snapshot:Snapshot,root:string,profile:string,events:Event[]|undefined,limits:string[]):Baseline{
 const reasons=[...new Set([...limits,...snapshot.capabilities.filter(c=>c.coverage!=='complete').map(c=>`inventory_${c.coverage}:${c.scope}`),...snapshot.scopes.filter(s=>!snapshot.capabilities.some(c=>c.scope===s)).map(s=>`inventory_unknown:${s}`)])].sort(sort);
 const observationUnknown=snapshot.scopes.length===0;
 if(observationUnknown)reasons.push('observation_scope_missing');
 const fileInventoryStatus=profile==='external'?'unknown':reasons.some(r=>r.startsWith('inventory_'))?'partial':'complete';
 return {schemaVersion:'1.0',project:snapshot.project,root,profile,revision:snapshot.revision,coverage:{fileInventoryStatus,observationStatus:observationUnknown?'unknown':reasons.length?'partial':'complete',reasons},subjects:snapshot.subjects.map(({id,digest,path})=>({id,digest,...(path?{path}:{})})),...(events?{unity:{events}}:{})};
}
export function changedBetween(before:Baseline,after:Baseline){
 const old=map(before.subjects), now=map(after.subjects);
 return [...new Set([...old.keys(),...now.keys()])].filter(id=>old.get(id)?.digest!==now.get(id)?.digest).sort(sort);
}
export function summarizeImpact(report:EvaluationReport,changed:string[],before:Baseline|undefined,after:Baseline,source:'inventory'|'git'|'declared'|'none'){
 const incomplete=({coverage}:Baseline)=>coverage.fileInventoryStatus!=='complete'||coverage.observationStatus!=='complete';
 const status=source==='none'?'unavailable':source==='declared'||incomplete(after)||(before&&incomplete(before))?'partial':'compared';
 const changedSet=new Set(changed), targets=new Map<string,Set<string>>();
 const dependency=new Map<string,string[]>(), checksBySubject=new Map<string,Set<string>>(), localChecks=new Map<string,Set<string>>();
 for(const v of report.verification){
  for(const b of v.bindings)for(const subject of b.subjects)if(changedSet.has(subject)){
   const cases=targets.get(v.claim)??new Set<string>();cases.add(subject);targets.set(v.claim,cases);
   const checks=checksBySubject.get(subject)??new Set<string>();checks.add(b.check);checksBySubject.set(subject,checks);
   const claimChecks=localChecks.get(v.claim)??new Set<string>();claimChecks.add(b.check);localChecks.set(v.claim,claimChecks);
  }
  for(const id of v.prerequisites){const rows=dependency.get(id)??[];rows.push(v.claim);dependency.set(id,rows);}
 }
 const queue=[...targets.keys()];
 for(let i=0;i<queue.length;i++){
  const claim=queue[i], sources=targets.get(claim)!;
  for(const next of dependency.get(claim)??[]){let nextSources=targets.get(next);if(!nextSources){nextSources=new Set();targets.set(next,nextSources);}const size=nextSources.size;for(const id of sources)nextSources.add(id);if(size!==nextSources.size)queue.push(next);}
 }
 const openChecks=report.diagnostics.filter(d=>d.code==='W300'&&targets.has(d.subject)).map(d=>({claim:d.subject,reason:d.reason,diagnostic:d.id,changedSubjects:[...targets.get(d.subject)!].sort(sort),checks:[...(localChecks.get(d.subject)??[])].sort(sort),nextAction:d.nextAction}));
 const affected=new Set(report.subjects.filter(s=>s.affected||changedSet.has(s.id)).map(s=>s.id));
 const affectedClaims=new Set(report.verification.filter(v=>affected.has(v.root)).map(v=>v.claim));
 const findings=report.diagnostics.filter(d=>{
  if(d.code==='W200')return affected.has(d.subject);
  if(d.code!=='W210'&&d.code!=='W400')return false;
  if(targets.has(d.subject)||d.refs.some(ref=>targets.has(ref)))return true;
  return [d.subject,...d.refs].some(id=>affectedClaims.has(id));
 });
 const previous=map(before?.unity?.events??[]), current=map(after.unity?.events??[]);
 const observations=before?[...new Set([...previous.keys(),...current.keys()])].sort(sort).flatMap(id=>{
  const old=previous.get(id), now=current.get(id);if(old?.digest===now?.digest)return [];
  return [{id,evidence:'static' as const,change:!old?'newly_observed':!now?'not_observed':'changed',before:old??null,after:now??null,checks:[...(checksBySubject.get(id)??[])].sort(sort)}];
 }):[];
 const paths=[...new Set([...(before?.subjects??[]),...after.subjects].filter(s=>s.path&&changedSet.has(s.id)).map(s=>s.path!))].sort(sort);
 return {schemaVersion:'1.0',project:after.project,baseline:before?.revision??null,revision:after.revision,status,source,coverage:{before:before?.coverage??null,after:after.coverage},changedCount:status==='unavailable'?null:changed.length,changedPathCount:paths.length,changedPaths:paths.slice(0,50),observations,openChecks,findings};
}
