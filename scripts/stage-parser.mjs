import {copyFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,sep} from 'node:path';
const from=new URL('../node_modules/@vscode/tree-sitter-wasm/',import.meta.url);
const dest=process.argv[2]?pathToFileURL(resolve(process.argv[2])+sep):new URL('../dist/',import.meta.url);
mkdirSync(dest,{recursive:true});
for(const [file,target] of [['wasm/tree-sitter.js','tree-sitter.cjs'],['wasm/tree-sitter.wasm','tree-sitter.wasm'],['wasm/tree-sitter-typescript.wasm','tree-sitter-typescript.wasm'],['wasm/tree-sitter-tsx.wasm','tree-sitter-tsx.wasm'],['wasm/tree-sitter-python.wasm','tree-sitter-python.wasm'],['wasm/tree-sitter-c-sharp.wasm','tree-sitter-c-sharp.wasm'],['LICENSE','tree-sitter-LICENSE.txt']])copyFileSync(new URL(file,from),fileURLToPath(new URL(target,dest)));
