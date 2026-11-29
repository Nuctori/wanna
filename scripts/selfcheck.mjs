import {generateKeyPairSync,sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdirSync,writeFileSync,lstatSync,mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest,fileId,readBytes,rootPath,safeFile,snapshotFiles,sort} from '../dist/workspace.js';
const own=rootPath(fileURLToPath(new URL('../',import.meta.url)));
const root=rootPath(process.argv[2]??own);
const baseline=process.argv[3]?rootPath(process.argv[3]):undefined;
const container=process.argv[4]==='--isolated';
if(root!==own&&!baseline)throw new Error('External candidate requires a trusted baseline checkout');
if(container&&(!baseline||baseline!==own||root===own))throw new Error('Isolation requires launching the trusted baseline script');
const cli=join(own,'dist','cli.js');
function run(command,args,opts={}){
 const p=spawnSync(command,args,{cwd:own,encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024,...opts});
 if(p.error)throw p.error;
 return {code:p.status,stdout:p.stdout,stderr:p.stderr};
}
function snapshot(target=root){
 const s=snapshotFiles(target,'wanna');
 const subjects=s.subjects.filter(x=>/^(src\/|test\/|schemas\/|scripts\/|\.github\/|package(?:-lock)?\.json$|tsconfig\.json$)/.test(x.path));
 for(const name of readdirSync(join(target,'dist')).sort(sort)){if(!/\.(?:js|cjs|wasm)$/.test(name))continue;const path=`dist/${name}`;subjects.push({id:fileId(path),kind:'artifact',scope:'workspace',digest:digest(readBytes(safeFile(target,path))),path});}
 subjects.sort((a,b)=>sort(a.path,b.path));
 if(!subjects.some(x=>x.path==='dist/cli.js'))throw new Error('Compiled CLI not found in snapshot');
 if(s.capabilities.some(x=>x.coverage!=='complete'))throw new Error('candidate snapshot incomplete');
 return {...s,revision:digest(JSON.stringify(subjects)),subjects};
}
const s=snapshot();
const b=baseline?snapshot(baseline):undefined;
const change=b?{schemaVersion:'1.0',project:'wanna',base:b.revision,head:s.revision,changedSubjects:[...new Set([...b.subjects,...s.subjects].map(x=>x.id))].filter(id=>b.subjects.find(x=>x.id===id)?.digest!==s.subjects.find(x=>x.id===id)?.digest).sort(sort),choices:[]}:undefined;
const relativeCli=relative(root,join(root,'dist','cli.js')).split(sep).join('/');
let test;
if(container){
 for(const path of ['dist','schemas'])if(!lstatSync(join(root,path)).isDirectory())throw new Error('Candidate container inputs must be real directories');
 safeFile(root,'package.json');
 test=run('docker',['run','--rm','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128','--memory=512m','--cpus=2','--tmpfs','/tmp:rw,noexec,nosuid,size=128m','--mount',`type=bind,src=${join(root,'dist')},dst=/candidate/dist,readonly`,'--mount',`type=bind,src=${join(root,'package.json')},dst=/candidate/package.json,readonly`,'--mount',`type=bind,src=${join(own,'test')},dst=/trusted/test,readonly`,'--mount',`type=bind,src=${join(root,'schemas')},dst=/trusted/schemas,readonly`,'--mount',`type=bind,src=${join(own,'scripts')},dst=/trusted/scripts,readonly`,'--mount',`type=bind,src=${join(own,'package.json')},dst=/trusted/package.json,readonly`,'-e','WANNA_TEST_CLI=/candidate/dist/cli.js','-e','WANNA_TEST_DIST=/candidate/dist','node:22-bookworm','node','--test','/trusted/test/*.test.mjs']);
}else{
 test=run(process.execPath,['--test'],{env:{...process.env,WANNA_TEST_CLI:join(root,relativeCli),WANNA_TEST_DIST:join(root,'dist')}});
}
if(test.code!==0){process.stderr.write(test.stdout+test.stderr);process.exitCode=1;}else{
 if(s.revision!==snapshot().revision)throw new Error('Sources changed during self-check');
 const key=generateKeyPairSync('ed25519');const inputs=s.subjects.map(({id,digest})=>({id,digest}));
 const payload=JSON.stringify({schemaVersion:'1.0',project:'wanna',id:'core-real-tests',provider:'self-ci',evidenceRef:'@regression',subject:fileId('src/cli.ts'),scope:'workspace',inputs,outcome:'pass',artifactRef:'sha256:'+digest(test.stdout)});
 const receipt={payload,signature:sign(null,Buffer.from(payload),key.privateKey).toString('base64')};
 const folder=join(root,'.wanna-run');mkdirSync(folder,{recursive:true});if(lstatSync(folder).isSymbolicLink())throw new Error('output directory is a symbolic link');
 const tmp=mkdtempSync(join(folder,'run-'));
 try{
  writeFileSync(join(tmp,'snapshot.json'),JSON.stringify(s),{flag:'wx'});writeFileSync(join(tmp,'receipts.jsonl'),JSON.stringify(receipt)+'\n',{flag:'wx'});
  const args=['check','--root',root,'--snapshot',relative(root,join(tmp,'snapshot.json')),'--receipts',relative(root,join(tmp,'receipts.jsonl')),'--receipt-key','self-ci='+key.publicKey.export({type:'spki',format:'der'}).toString('base64'),'--json'];
  if(baseline)args.push('--baseline-dir',baseline);
  if(change){const path=join(tmp,'change.json');writeFileSync(path,JSON.stringify(change),{flag:'wx'});args.push('--change',relative(root,path));}
  const result=run(process.execPath,[cli,...args]);if(result.code!==0){process.stdout.write(result.stdout);process.stderr.write(result.stderr);process.exitCode=result.code??2;}
  else{const out=JSON.parse(result.stdout);if(out.diagnostics.some(d=>d.code==='W300'||d.code==='W400'))throw new Error('self-check did not establish delivery obligations');process.stdout.write(JSON.stringify({tests:'passed',revision:s.revision,receipt:JSON.parse(payload).artifactRef,coverage:out.coverage,openDiagnostics:out.diagnostics.length,changeMode:change?'baseline-diff':'full',changedSubjects:change?.changedSubjects??[],affectedRoots:out.roots.filter(x=>x.affected&&x.decisions.length).map(x=>x.id)},null,2)+'\n');}
 }finally{rmSync(tmp,{recursive:true,force:true});}
}
