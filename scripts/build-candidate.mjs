// This program is run from the trusted checkout, never from the candidate.
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,lstatSync,mkdtempSync,rmSync,readdirSync,mkdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {rootPath,readBytes,safeFile} from '../dist/workspace.js';
const own=rootPath(fileURLToPath(new URL('../',import.meta.url)));
const root=rootPath(process.argv[2]);
if(root===own||existsSync(join(root,'dist')))throw new Error('Expected a candidate without prebuilt output');
const tmp=mkdtempSync(join(tmpdir(),'wanna-build-'));
try{
 const files=[];
 function copy(dir){for(const item of readdirSync(join(root,dir),{withFileTypes:true})){
  const path=dir+'/'+item.name;if(item.isSymbolicLink())throw new Error('Candidate contains symbolic links');
  if(item.isDirectory())copy(path);else if(item.isFile()&&item.name.endsWith('.ts')){const actual=safeFile(root,path);readBytes(actual);files.push(path);if(files.length>500)throw new Error('Too many candidate source files');mkdirSync(join(tmp,dir),{recursive:true});copyFileSync(actual,join(tmp,path));}
 }}
 if(!lstatSync(join(root,'src')).isDirectory())throw new Error('Candidate src must be a real directory');copy('src');
 const typesDir=join(tmp,'node_modules','@vscode','tree-sitter-wasm');mkdirSync(typesDir,{recursive:true});
 copyFileSync(join(own,'node_modules','@vscode','tree-sitter-wasm','wasm','web-tree-sitter.d.ts'),join(typesDir,'index.d.ts'));
 const result=spawnSync(process.execPath,[join(own,'node_modules','typescript','bin','tsc'),'--module','ES2022','--moduleResolution','Bundler','--target','ES2022','--strict','--types','node','--typeRoots',join(own,'node_modules','@types'),'--noEmitOnError','--rootDir','src','--outDir','dist',...files.sort()],{cwd:tmp,stdio:'inherit',timeout:180000});
 if(result.error)throw result.error;if(result.status!==0)process.exitCode=result.status??2;
 else{mkdirSync(join(root,'dist'));for(const name of readdirSync(join(tmp,'dist'))){if(!name.endsWith('.js'))throw new Error('Unexpected candidate output');copyFileSync(join(tmp,'dist',name),join(root,'dist',name));}
  const assets=spawnSync(process.execPath,[join(own,'scripts','stage-parser.mjs'),join(root,'dist')],{stdio:'inherit',timeout:15000});if(assets.error)throw assets.error;if(assets.status!==0)process.exitCode=assets.status??2;
 }
}finally{rmSync(tmp,{recursive:true,force:true});}
