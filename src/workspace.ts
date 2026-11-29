import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {constants,closeSync,fstatSync,lstatSync,openSync,readdirSync,readSync,realpathSync} from 'node:fs';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import {TextDecoder} from 'node:util';
import {InputError,type Change,type Snapshot,type Subject} from './types.js';
import {parse} from './parser.js';
const maxFile=16*1024*1024, maxFiles=20000;
const excluded=new Set(['.git','.wanna','node_modules']);
export const sort=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const digest=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
export function rootPath(path:string){return realpathSync(resolve(path));}
function inside(root:string,path:string){const rel=relative(root,path);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);}
export function safeFile(root:string,path:string):string {
 const absolute=resolve(root,path);if(!inside(root,absolute))throw new InputError('path escapes input root');
 let cursor=root;for(const component of relative(root,absolute).split(sep)){cursor=join(cursor,component);if(lstatSync(cursor).isSymbolicLink())throw new InputError('symbolic links are not accepted as inputs');}
 const actual=realpathSync(absolute);if(!inside(root,actual))throw new InputError('resolved path escapes input root');return actual;
}
export function readBytes(path:string):Buffer{
 const fd=openSync(path,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{const before=fstatSync(fd);if(!before.isFile()||before.size>maxFile)throw new InputError('not a regular bounded input file');const result=Buffer.alloc(before.size);let offset=0;while(offset<result.length){const count=readSync(fd,result,offset,result.length-offset,offset);if(!count)break;offset+=count;}const after=fstatSync(fd);if(offset!==result.length||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new InputError('input changed while being read');return result;}finally{closeSync(fd);}
}
export function utf8(data:Buffer):string{try{return new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{throw new InputError('invalid UTF-8 input');}}
export function readInput(root:string,path:string){return utf8(readBytes(safeFile(root,path)));}
export function readOptional(root:string,path:string):string|undefined{try{return readInput(root,path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}}
export function json(text:string):unknown{try{return JSON.parse(text) as unknown;}catch{throw new InputError('invalid JSON input');}}
export function loadDeclarations(root:string){
 const folder=join(root,'.wanna');let names:string[];try{const s=lstatSync(folder);if(!s.isDirectory()||s.isSymbolicLink())throw new InputError('.wanna must be a real directory');names=readdirSync(folder).filter(n=>n.endsWith('.war')).sort(sort);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
 if(names.length>500)throw new InputError('too many declaration files');let size=0;return names.flatMap(n=>{const path='.wanna/'+n;const text=readInput(root,path);size+=text.length;if(size>4*1024*1024)throw new InputError('declarations exceed size limit');return parse(text,path);});
}
export function git(root:string,args:string[]){return execFileSync('git',['-C',root,...args],{maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:15000,env:{...process.env,GIT_ALLOW_PROTOCOL:' ',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}});}
export function gitPrefix(root:string){const p=utf8(git(root,['rev-parse','--show-prefix'])).replace(/\r?\n$/,'');if(p&&(!p.endsWith('/')||p.startsWith('/')||p.slice(0,-1).split('/').some(segment=>!segment||segment==='.'||segment==='..')))throw new InputError('invalid Git worktree prefix');return p;}
function gitRoot(root:string){try{return rootPath(utf8(git(root,['rev-parse','--show-toplevel'])).trimEnd());}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'||(error as {status?:number}).status===128)return undefined;throw error;}}
function isExcluded(path:string){return path.split('/').some(p=>excluded.has(p));}
function files(root:string, prune:(path:string)=>boolean=()=>false){
 if(gitRoot(root))return [...new Set(utf8(git(root,['ls-files','--cached','--others','--exclude-standard','-z','--','.'])).split('\0').filter(p=>p&&!isExcluded(p)))].sort(sort);
 const result:string[]=[];const dirs=[''];let seen=0;
 while(dirs.length){const dir=dirs.pop()!;for(const entry of readdirSync(join(root,dir),{withFileTypes:true})){if(++seen>maxFiles)throw new InputError('workspace exceeds discovery limit; pass a bounded snapshot');if(excluded.has(entry.name))continue;const p=dir?dir+'/'+entry.name:entry.name;if(entry.isDirectory()&&!entry.isSymbolicLink()){if(!prune(p))dirs.push(p);}else result.push(p);}}
 return result.sort(sort);
}
export function fileId(path:string){return '@file.p'+Buffer.from(path).toString('hex');}
export function snapshotFiles(root:string,project:string,selection?:(path:string)=>boolean,prune?:(path:string)=>boolean):Snapshot{
 const results:Subject[]=[];const paths=files(root,prune).filter(path=>selection?.(path)??true);if(paths.length>maxFiles)throw new InputError('workspace exceeds file limit');let incomplete=false;
 for(const path of paths){try{const full=safeFile(root,path);if(!lstatSync(full).isFile()){incomplete=true;continue;}results.push({id:fileId(path),kind:'file',scope:'workspace',digest:digest(readBytes(full)),path});}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;if(error instanceof InputError){incomplete=true;continue;}throw error;}}
 return{schemaVersion:'1.0',project,revision:digest(JSON.stringify(results)),scopes:['workspace'],subjects:results,edges:[],capabilities:[{scope:'workspace',coverage:incomplete?'partial':'complete',...(incomplete?{reason:'Some entries could not be safely inspected'}:{})}]};
}
export function gitChange(root:string,snapshot:Snapshot,base:string):Change|undefined{
 if(!/^[a-zA-Z0-9][a-zA-Z0-9._/@^~{}-]{0,199}$/.test(base))throw new InputError('invalid git base');const top=gitRoot(root);if(!top)return undefined;
 let commit:string;try{commit=utf8(git(root,['rev-parse','--verify','--end-of-options',base+'^{commit}'])).trim();}catch(error){if((error as {status?:number}).status===128)return undefined;throw error;}
 if(!/^[a-f0-9]{40,64}$/.test(commit))throw new InputError('invalid git object id');
 const prefix=gitPrefix(root);const local=(p:string)=>prefix?(p.startsWith(prefix)?p.slice(prefix.length):''):p;
 const paths=utf8(git(root,['diff','--name-only','--no-renames','--no-ext-diff','-z',commit,'--','.'])).split('\0').map(local).filter(p=>p&&!isExcluded(p));
 const newPaths=utf8(git(root,['ls-files','--others','--exclude-standard','-z','--','.'])).split('\0').filter(p=>p&&!isExcluded(p));
 const changedPaths=new Set([...paths,...newPaths]);
 const changedSubjects=new Set([...changedPaths].map(fileId));
 for(const subject of snapshot.subjects)if(subject.path&&changedPaths.has(subject.path))changedSubjects.add(subject.id);
 return{schemaVersion:'1.0',project:snapshot.project,base:commit,head:snapshot.revision,changedSubjects:[...changedSubjects].sort(sort),choices:[]};
}
