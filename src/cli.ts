#!/usr/bin/env node
import {isAbsolute,relative,sep} from 'node:path';
import {evaluate} from './engine.js';
import {changedBetween,makeBaseline,readBaseline,summarizeImpact} from './impact.js';
import {detectUnity,observeUnity,unityPaths,unityPrune} from './unity.js';
import {discoverSymbols,type SymbolLimit} from './symbols.js';
import {parse} from './parser.js';
import {decodeChange,decodePolicy,decodeSnapshot} from './protocol.js';
import {importReceipts} from './trust.js';
import {InputError,type Declaration,type Diagnostic} from './types.js';
import {digest,git,gitChange,json,loadDeclarations,readBytes,readInput,readOptional,rootPath,snapshotFiles,sort,utf8} from './workspace.js';

const usage=`wanna 1.0.0 — intent and assurance checker
Usage: wanna scan|check|explain [diagnostic-id] [options]
  --root DIR              project root (default current directory)
  --json                  machine-readable report
  --snapshot FILE         explicit workspace Snapshot JSON
  --files-only            skip syntax discovery; keep file inventory only
  --change FILE           explicit Change JSON
  --compare FILE          compare a previous scan's JSON output
  --summary               output only change impact and exit status (check)
  --inventory             output a compact comparison baseline (scan)
  --base REF              Git baseline for change detection
  --baseline-dir DIR      trusted policy and declarations from a separate checkout
  --protected-base        read trusted policy and declarations from --base Git commit
  --receipts FILE         signed Receipt JSON Lines, relative to root
  --receipt-key ID=BASE64 operator-provided Ed25519 SPKI DER for an approved provider
`;
function argumentsFor(args:string[]){
 const command=args.shift();if(command!=='scan'&&command!=='check'&&command!=='explain')throw new InputError('expected scan, check or explain');
 const id=command==='explain'?args.shift():undefined;if(command==='explain'&&(!id||id.startsWith('-')))throw new InputError('explain requires a diagnostic id');
 const options=new Map<string,string>();const flags=new Set(['--json','--protected-base','--files-only','--summary','--inventory']);const values=new Set(['--root','--snapshot','--change','--base','--baseline-dir','--receipts','--receipt-key','--compare']);
 while(args.length){const key=args.shift()!;if(options.has(key))throw new InputError(`duplicate option ${key}`);if(flags.has(key)){options.set(key,'');continue;}if(!values.has(key))throw new InputError(`unknown option ${key}`);const value=args.shift();if(!value||value.startsWith('--'))throw new InputError(`missing value for ${key}`);options.set(key,value);}
 if(options.has('--protected-base')&&(!options.has('--base')||options.has('--baseline-dir')))throw new InputError('--protected-base requires --base and excludes --baseline-dir');
 return{command,id,options};
}
function auxiliary(project:string,code:'E001'|'W100',reason:string,fact:string):Diagnostic{
 return{id:code+'-'+digest(JSON.stringify([project,code,reason])).slice(0,24),code,reason,severity:code==='E001'?'error':'warning',subject:'@workspace.root',refs:[],facts:[fact],missing:[],nextAction:code==='E001'?'Correct the input and rerun.':'Check input provenance and retry.',askUser:false};
}
function readProtected(root:string,commit:string){
 const top=rootPath(utf8(git(root,['rev-parse','--show-toplevel'])).trimEnd());const dir=relative(top,root).split(sep).join('/');if(dir==='..'||dir.startsWith('../'))throw new InputError('root outside baseline repository');
 const folder=(dir?dir+'/':'')+'.wanna';const contents=utf8(git(top,['ls-tree','-rz',commit,'--',folder+'/'])).split('\0').filter(Boolean);
 const texts=new Map<string,string>();for(const line of contents){const m=/^(100644|100755) blob ([a-f0-9]{40,64})\t(.+)$/u.exec(line);if(!m)throw new InputError('invalid protected .wanna tree entry');const name=m[3].slice(folder.length+1);if(!name.includes('/')&&(name.endsWith('.war')||name==='policy.json'))texts.set(name,utf8(git(top,['cat-file','blob',m[2]])));}
 if(!texts.has('policy.json'))throw new InputError('protected base lacks .wanna/policy.json');
 const declarations=[...texts].filter(([name])=>name.endsWith('.war')).sort(([a],[b])=>sort(a,b)).flatMap(([name,text])=>parse(text,folder+'/'+name));return{policyText:texts.get('policy.json')!,declarations};
}
async function main(args:string[]){
 if(args.length===1&&['--help','-h'].includes(args[0])){process.stdout.write(usage);return 0;}
 if(args.length===1&&args[0]==='--version'){process.stdout.write('1.0.0\n');return 0;}
 const {command,id,options}=argumentsFor(args);const requested=rootPath(options.get('--root')??process.cwd());
 const inventory=options.has('--inventory');if(inventory&&command!=='scan')throw new InputError('--inventory requires scan');
 const plainScan=command==='scan'&&[...options.keys()].every(k=>['--root','--json','--inventory'].includes(k));
 const compare=options.get('--compare');const summary=options.has('--summary');
 if((compare||summary)&&command!=='check')throw new InputError('--compare and --summary require check');
 if(summary&&!compare&&!options.has('--base')&&!options.has('--change'))throw new InputError('--summary requires --compare, --base or --change');
 if(compare&&options.has('--protected-base'))throw new InputError('--compare is advisory and cannot select a protected baseline');
 const automatic=!options.has('--snapshot')&&!options.has('--files-only');
 const unityProject=automatic?detectUnity(requested,plainScan||!!compare):undefined;
 if(unityProject&&(unityProject.truncated||unityProject.candidates.length>1))throw new InputError(`Unity root is ambiguous or discovery was bounded; use --root with the intended project (${unityProject.candidates.join(', ')})`);
 const root=unityProject?.root??requested;
 const policyText=readOptional(root,'.wanna/policy.json');const policy=policyText===undefined?{}:decodePolicy(json(policyText));
 let referencePolicy,baselineDeclarations:Declaration[]|undefined;
 const trusted=options.get('--baseline-dir');if(trusted){const baseRoot=rootPath(trusted);if(baseRoot===root)throw new InputError('trusted checkout must differ from candidate');referencePolicy=decodePolicy(json(readInput(baseRoot,'.wanna/policy.json')));baselineDeclarations=loadDeclarations(baseRoot);}
 const base=options.get('--base');
 const snapshotPath=options.get('--snapshot');const explicit=snapshotPath?decodeSnapshot(json(readInput(root,snapshotPath))):undefined;
 if(explicit&&options.has('--files-only'))throw new InputError('--snapshot excludes --files-only');
 const profiled=!!unityProject?.root&&(plainScan||!!compare);
 const profile=profiled?'unity-source-and-wiring':explicit?'external':options.has('--files-only')?'files':'full';
 let snapshot=explicit??snapshotFiles(root,(referencePolicy??policy).project??'workspace',profiled?unityPaths:undefined,profiled?unityPrune:undefined);
 let limits:SymbolLimit[]=[];
 if(!explicit&&!options.has('--files-only'))({snapshot,limits}=await discoverSymbols(root,snapshot));
 const unity=unityProject?.root?observeUnity(root,snapshot):undefined;
 if(unity){limits.push(...unity.limits);const subjects=[...snapshot.subjects,...unity.events.map(e=>({id:e.id,kind:'unity-event',scope:'workspace',digest:e.digest,path:e.path,line:e.line,name:e.method}))].sort((a,b)=>sort(a.id,b.id));snapshot={...snapshot,subjects,revision:digest(JSON.stringify(subjects))};}
 let detected=base===undefined?undefined:gitChange(root,snapshot,base);
 if(options.has('--protected-base')){if(!detected)throw new InputError('protected Git base unavailable');const data=readProtected(root,detected.base);referencePolicy=decodePolicy(json(data.policyText));baselineDeclarations=data.declarations;
  if(!explicit&&snapshot.project!==(referencePolicy.project??'workspace')){snapshot={...snapshot,project:referencePolicy.project??'workspace'};detected={...detected,project:snapshot.project};}}
 const authority=referencePolicy??policy;
 const receiptKey=options.get('--receipt-key');let receiptAuthority=authority;
 if(receiptKey){const m=/^([A-Za-z0-9_.-]+)=([A-Za-z0-9+/]{59}=)$/.exec(receiptKey);if(!m||!authority.providers||!Object.hasOwn(authority.providers,m[1]))throw new InputError('operator receipt key must name an approved provider');
  if(authority.receiptKeys&&Object.hasOwn(authority.receiptKeys,m[1]))throw new InputError('operator receipt key cannot replace a pinned key');
  receiptAuthority={...authority,receiptKeys:{...authority.receiptKeys,[m[1]]:`-----BEGIN PUBLIC KEY-----\n${m[2]}\n-----END PUBLIC KEY-----\n`}};}
 const changePath=options.get('--change');let change=changePath?decodeChange(json(readInput(root,changePath))):detected;
 if(changePath&&detected){if(change!.base!==detected.base)throw new InputError('supplied change does not target the Git baseline');change={...change!,changedSubjects:[...new Set([...detected.changedSubjects,...change!.changedSubjects])].sort(sort)};}
 const current=makeBaseline(snapshot,root,profile,unity?.events,[...limits.map(l=>l.reason),...(profile==='files'?['symbol_discovery_disabled']:[])]);
 const prior=compare?readBaseline(json(isAbsolute(compare)?utf8(readBytes(compare)):readInput(requested,compare)),current):undefined;
 const changed=[...new Set([...(change?.changedSubjects??[]),...(prior?changedBetween(prior,current):[])])].sort(sort);
 const receiptPath=options.get('--receipts');const imported=receiptPath?importReceipts(readInput(root,receiptPath),receiptAuthority):{receipts:[],rejected:0};
 // The Unity profile is an observation view: comparison must not narrow the assurance input.
 let assuranceSnapshot=snapshot,assuranceLimits=limits;
 const declarations=loadDeclarations(root);
 if(compare&&profiled&&(declarations.length||policyText!==undefined||referencePolicy||options.has('--base')||changePath||receiptPath)){
  const discovered=await discoverSymbols(root,snapshotFiles(root,authority.project??'workspace'));
  const observed=observeUnity(root,discovered.snapshot);
  const subjects=[...discovered.snapshot.subjects,...observed.events.map(e=>({id:e.id,kind:'unity-event',scope:'workspace',digest:e.digest,path:e.path,line:e.line,name:e.method}))].sort((a,b)=>sort(a.id,b.id));
  assuranceSnapshot={...discovered.snapshot,subjects,revision:digest(JSON.stringify(subjects))};
  assuranceLimits=[...discovered.limits,...observed.limits];
 }
 const report=evaluate({mode:command==='scan'?'scan':'check',declarations,snapshot:assuranceSnapshot,change,receipts:imported.receipts,policy,referencePolicy,baselineDeclarations});
 const extras:Diagnostic[]=[];if(unityProject?.depthLimited)extras.push(auxiliary(snapshot.project,'W100','unity_search_depth','Unity discovery searches two levels; use --root with the intended Unity project if it is deeper.'));if(base&&!detected)extras.push(auxiliary(snapshot.project,'W100','baseline_unavailable','Git base unavailable; ran without incremental baseline.'));
 for(const {subject,reason,detail} of assuranceLimits){if(reason==='file_only')continue;const d=auxiliary(snapshot.project,'W100',reason,detail);extras.push({...d,subject,id:'W100-'+digest(JSON.stringify([snapshot.project,'W100',reason,subject,[]])).slice(0,24),nextAction:'Review the recorded coverage limit or supply a fuller semantic snapshot.'});}
 if(imported.rejected)extras.push(auxiliary(snapshot.project,'W100','receipts_untrusted',`${imported.rejected} unsigned or untrusted receipt(s) ignored.`));
 for(const extra of extras){extra.severity=authority.severity?.W100??extra.severity;report.diagnostics.push(extra);report.explain[extra.id]={diagnostic:extra,paths:[]};if(report.exitCode===0&&extra.severity==='error')report.exitCode=1;}
 const symbolDiscovery={mode:explicit?'external':options.has('--files-only')?'off':'syntax',limits};
 const impact=(prior||change||summary)?summarizeImpact(report,changed,prior,current,prior?'inventory':changePath?'declared':detected?'git':'none'):undefined;
 const result=id&&Object.hasOwn(report.explain,id)?report.explain[id]:id?undefined:inventory?{...current,exitCode:report.exitCode,...(report.exitCode?{blocking:report.diagnostics.filter(d=>d.severity==='error').slice(0,20)}:{})}:summary?{exitCode:report.exitCode,impact,diagnostics:report.diagnostics.filter(d=>d.severity==='error'||d.code==='W100').slice(0,20)}:{...report,schemaVersion:current.schemaVersion,project:current.project,root:current.root,profile,revision:current.revision,coverage:{...report.coverage,...current.coverage},symbolDiscovery,...(impact?{impact}:{}),...(unity?{unity:{root:relative(requested,root).split(sep).join('/')||'.',profile:profiled?'unity-source-and-wiring':'full',events:unity.events}}:{})};if(!result)throw new InputError('diagnostic not found for the supplied inputs');
 if(options.has('--json')||id||summary||inventory){process.stdout.write(JSON.stringify(result,null,inventory?0:2)+'\n');}
 else{process.stdout.write(`wanna: ${report.coverage.discovered} objects; ${report.diagnostics.length} diagnostics\n`);if(unity)process.stdout.write(`Unity: ${relative(requested,root).split(sep).join('/')||'.'}; ${unity.events.length} static serialized call(s); use --json for observations.\n`);const subjects=new Map(report.subjects.map(s=>[s.id,s]));for(const d of report.diagnostics.slice(0,50)){const s=subjects.get(d.subject);const where=s?.path?`${s.path}${s.line?`:${s.line}:${s.column}`:''}${s.qualifiedName?` ${s.qualifiedName}`:''}`:d.subject;process.stdout.write(`${d.severity} ${d.code} ${d.id} ${JSON.stringify(where)}: ${d.reason}\n`);}if(report.diagnostics.length>50)process.stdout.write('Display truncated; use --json for all diagnostics.\n');}
 return report.exitCode;
}
const args=process.argv.slice(2);try{process.exitCode=await main([...args]);}catch(error){const message=error instanceof InputError?error.message:'Could not safely read or evaluate inputs';const diagnostic=auxiliary('workspace','E001','invalid_input',message);if(args.includes('--json')||args.includes('--summary')||args.includes('--inventory'))process.stdout.write(JSON.stringify({exitCode:2,diagnostics:[diagnostic]})+'\n');else process.stderr.write(`wanna: ${message}\n`);process.exitCode=2;}
