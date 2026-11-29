import {lstatSync,readdirSync} from 'node:fs';
import {join,relative,sep} from 'node:path';
import {digest,readInput,sort} from './workspace.js';
import type {Snapshot} from './types.js';
import type {SymbolLimit} from './symbols.js';
const ignored=/^(?:\..*|library|temp|obj|logs|node_modules|packages|usersettings|.*\.worktrees)$/i;
function realDirectory(path:string){try{return lstatSync(path).isDirectory();}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
function isUnity(path:string){if(!realDirectory(join(path,'Assets'))||!realDirectory(join(path,'ProjectSettings')))return false;try{return lstatSync(join(path,'ProjectSettings','ProjectVersion.txt')).isFile();}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
export function detectUnity(root:string,nested:boolean){
 if(isUnity(root))return {root,candidates:['.'],truncated:false};
 if(!nested)return {candidates:[],truncated:false};
 const queue=[{path:root,depth:0}];const hits:string[]=[];let visited=0,truncated=false,depthLimited=false;
 for(const {path,depth} of queue){
  if(++visited>256){truncated=true;break;}
  if(depth>0&&isUnity(path)){hits.push(path);continue;}
  if(depth>=2){if(readdirSync(path,{withFileTypes:true}).some(e=>e.isDirectory()&&!ignored.test(e.name)))depthLimited=true;continue;}
  for(const ent of readdirSync(path,{withFileTypes:true}).sort((a,b)=>sort(a.name,b.name)))if(ent.isDirectory()&&!ignored.test(ent.name))queue.push({path:join(path,ent.name),depth:depth+1});
 }
 const candidates=hits.map(x=>relative(root,x).split(sep).join('/'));
 return {root:hits.length===1&&!truncated?hits[0]:undefined,candidates,truncated,depthLimited};
}
export const unityPaths=(path:string)=>/^(?:Assets\/.*\.(?:cs|prefab|unity|asmdef)|ProjectSettings\/ProjectVersion\.txt|Packages\/manifest\.json)$/i.test(path);
export const unityPrune=(path:string)=>!path.startsWith('Assets')&&!['ProjectSettings','Packages'].includes(path)||path.startsWith('Packages/');
export interface UnityEvent {id:string;path:string;line:number;method:string;targetType:string;targetFileId?:string;targetGuid?:string;callState?:number;digest:string;evidence:'static';binding:'unverified'}
export function observeUnity(root:string,snapshot:Snapshot){
 const events:UnityEvent[]=[],limits:SymbolLimit[]=[];
 for(const file of snapshot.subjects){
  if(!file.path||!/\.(prefab|unity)$/i.test(file.path))continue;
  const note=(reason:string,detail:string)=>limits.push({subject:file.id,reason,detail});
  let text:string;try{text=readInput(root,file.path);}catch{note('unity_asset_unreadable','Unity asset not readable as bounded UTF-8');continue;}
  if(!/^%YAML\b/u.test(text)){note('unity_asset_format','Unity asset is not supported text serialization');continue;}
  if(digest(text)!==file.digest&&digest('\ufeff'+text)!==file.digest){note('unity_asset_changed','Unity asset changed since inventory');continue;}
  const lines=text.split(/\r?\n/u);
  let block='',eventIndex=0,inCalls=false,indent=0,itemIndent:number|undefined,persistent=false,unresolved=0;
  for(const [i,line] of lines.entries()){
   const document=/^--- !u!\d+ &(-?\d+)/.exec(line);if(document){block=document[1];eventIndex=0;inCalls=persistent=false;continue;}
   if(/^\s*m_PersistentCalls:\s*$/.test(line)){persistent=true;continue;}
   const calls=/^(\s*)m_Calls:\s*(.*)$/.exec(line);if(persistent&&calls){persistent=false;const value=calls[2].trim();inCalls=!value||value.startsWith('#');indent=calls[1].length;itemIndent=undefined;if(!/^\[\s*\]\s*(?:#.*)?$/.test(value))unresolved++;continue;}
   const item=/^( *)- (.*)$/.exec(line);
   if(inCalls&&item&&item[1].length>=indent&&(itemIndent===undefined||item[1].length===itemIndent)){
    itemIndent=item[1].length;
    const fields=new Map<string,{value:string;line:number}>();let duplicate=false;
    const field=(value:string,line:number)=>{const m=/^(m_Target|m_TargetAssemblyTypeName|m_MethodName|m_CallState):\s*(.*?)\s*$/.exec(value);if(m){if(fields.has(m[1]))duplicate=true;fields.set(m[1],{value:m[2],line});}};
    field(item[2],i+1);
    for(let j=i+1;j<lines.length;j++){
     const child=lines[j];if(!child.trim()||child.trimStart().startsWith('#'))continue;
     const column=child.search(/\S/);if(column<=itemIndent)break;
     if(column===itemIndent+2)field(child.slice(column),j+1);
    }
    const id='@unity.e'+digest(JSON.stringify([file.path,block,eventIndex++]));
    const target=/^\{([^}]*)\}$/.exec(fields.get('m_Target')?.value??'')?.[1];
    const fileId=target&&/(?:^|,)\s*fileID:\s*(-?\d+)\s*(?:,|$)/.exec(target)?.[1];
    const type=fields.get('m_TargetAssemblyTypeName')?.value;
    const method=fields.get('m_MethodName');
    const state=fields.get('m_CallState')?.value;
    if(duplicate||!method||!(/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(method.value))||!type||!fileId||fileId==='0'||(state!==undefined&&!/^\d$/.test(state)))continue;
    const targetGuid=/\bguid:\s*([a-f0-9]{32})\b/i.exec(target??'')?.[1];
    const observed={path:file.path,method:method.value,targetType:type,targetFileId:fileId,...(targetGuid?{targetGuid}:{}),...(state!==undefined?{callState:Number(state)}:{})};
    events.push({id,...observed,line:method.line,digest:digest(JSON.stringify(observed)),evidence:'static',binding:'unverified'});
   }else if(inCalls&&line.trim()&&!line.trimStart().startsWith('#')&&line.search(/\S/)<=indent&&!item)inCalls=false;
  }
  if(unresolved)note('unity_event_unverified',`${unresolved} serialized call(s) were observed but target component identity and Unity binding were not verified.`);
 }
 return {events,limits};
}
