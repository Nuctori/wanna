import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {extname} from 'node:path';
import type {Node, Parser, Language} from '@vscode/tree-sitter-wasm';
import type {Snapshot, Subject} from './types.js';
import {digest,readBytes,safeFile,sort,utf8} from './workspace.js';

type Grammar='typescript'|'tsx'|'python'|'c-sharp';
export interface SymbolLimit {subject:string;reason:string;detail:string}
const grammars:Record<string,Grammar>={'.ts':'typescript','.mts':'typescript','.cts':'typescript','.tsx':'tsx','.py':'python','.pyi':'python','.cs':'c-sharp'};
const otherSource=new Set('.js .jsx .mjs .cjs .rs .go .java .kt .kts .c .h .cc .cpp .hpp .cs .fs .fsx .vb .php .rb .lua .ex .exs .swift .scala .sh .bash .ps1 .dart .zig .jl .r .vue .svelte .gd .sql .clj .ml .mli .erl .hs .nim .sol'.split(' '));
const namedKinds:Record<string,string>={namespace_declaration:'namespace',file_scoped_namespace_declaration:'namespace',struct_declaration:'struct',record_declaration:'record',method_declaration:'method',constructor_declaration:'constructor',local_function_statement:'function',property_declaration:'property',function_definition:'function',class_definition:'class',function_declaration:'function',generator_function_declaration:'function',function_signature:'function',method_definition:'method',method_signature:'method',abstract_method_signature:'method',class_declaration:'class',abstract_class_declaration:'class',interface_declaration:'interface',type_alias_declaration:'type',type_alias_statement:'type',enum_declaration:'enum',enum_assignment:'field',internal_module:'namespace',module:'namespace',public_field_definition:'field',property_signature:'field',variable_declarator:'variable'};
const require=createRequire(import.meta.url);
const asset=(name:string)=>fileURLToPath(new URL(name,import.meta.url));
function named(node:Node,grammar:Grammar):{name:Node;kind:string}|undefined{
 if(!Object.hasOwn(namedKinds,node.type))return undefined;
 let name=node.childForFieldName('name');let kind=namedKinds[node.type];
 if(node.type==='type_alias_statement')name=node.childForFieldName('left')?.namedChild(0)??null;
 if(node.type==='function_definition'&&node.parent?.parent?.type==='class_definition')kind='method';
 if(node.type==='variable_declarator'&&['arrow_function','function_expression','generator_function'].includes(node.childForFieldName('value')?.type??''))kind='function';
 if(!name||!(['identifier','type_identifier','property_identifier','private_property_identifier'].includes(name.type)||(grammar==='c-sharp'&&kind==='namespace'&&name.type==='qualified_name')))return undefined;
 if(grammar==='python'&&node.type==='module')return undefined;
 return {name,kind};
}
function dynamic(node:Node,grammar:Grammar){
 if(grammar==='python'&&node.type!=='call'||grammar!=='python'&&node.type!=='call_expression')return false;
 const f=node.childForFieldName('function');if(!f)return false;
 return ['getattr','setattr','delattr','eval','exec','__import__','import','Function','require'].includes(f.text) && (!['require','import'].includes(f.text)||!['string','string_literal'].includes(node.childForFieldName('arguments')?.namedChild(0)?.type??'')) || ['subscript_expression','subscript'].includes(f.type);
}
/** Reads verified inventory bytes, discovers only syntactic declarations, and never grants ownership. */
export async function discoverSymbols(root:string,inventory:Snapshot):Promise<{snapshot:Snapshot;limits:SymbolLimit[]}>{
 const limits:SymbolLimit[]=[], symbols:Subject[]=[];
 const supported=inventory.subjects.filter(s=>s.path&&Object.hasOwn(grammars,extname(s.path).toLowerCase()));
 const supportedIds=new Set(supported.map(file=>file.id));
 for(const file of inventory.subjects)if(file.path&&!supportedIds.has(file.id))limits.push({subject:file.id,reason:otherSource.has(extname(file.path).toLowerCase())?'unsupported_language':'file_only',detail:'File inventory only; no configured syntax grammar for this file.'});
 if(!supported.length)return {snapshot:inventory,limits};
 const wasm=require('./tree-sitter.cjs') as typeof import('@vscode/tree-sitter-wasm');
 await wasm.Parser.init({locateFile:()=>asset('tree-sitter.wasm')});
 const languages=new Map<Grammar,Language>(); const parser:Parser=new wasm.Parser();
 try{for(const file of supported){
   const path=file.path!; const grammar=grammars[extname(path).toLowerCase()];
   const noted=new Set<string>();
   const note=(reason:string,detail:string)=>{if(!noted.has(reason)){noted.add(reason);limits.push({subject:file.id,reason,detail});}};
   let text:string;
   try{const bytes=readBytes(safeFile(root,path));if(digest(bytes)!==file.digest){note('input_changed','File changed while building the symbol snapshot.');continue;}if(bytes.length>512*1024){note('symbol_budget','File exceeds the symbol parser input limit.');continue;}text=utf8(bytes);}catch{note('symbol_input','Source could not be read as bounded UTF-8.');continue;}
   let language=languages.get(grammar);if(!language){language=await wasm.Language.load(asset(`tree-sitter-${grammar}.wasm`));languages.set(grammar,language);}parser.setLanguage(language);
   let rounds=0;const tree=parser.parse(text,undefined,{progressCallback:()=>++rounds>5000});if(!tree){parser.reset();note('symbol_budget','Syntax parser stopped at its work limit.');continue;}
   try{
    const all=new Map<string,Subject[]>();let hadDynamic=false, unmodeled=false, visited=0;
    const stack:{node:Node;parents:string[];identitySafe:boolean}[]=[{node:tree.rootNode,parents:[],identitySafe:true}];
    while(stack.length){const {node,parents,identitySafe}=stack.pop()!;if(++visited>50000){note('symbol_budget','Syntax inventory hit its node limit.');break;}
     let next=parents,safe=identitySafe;const declaration=named(node,grammar);
     if(['statement_block','block','switch_body'].includes(node.type)&&(!node.parent||node.parent.childForFieldName('body')?.id!==node.id||!['function_definition','class_definition','function_declaration','generator_function_declaration','method_definition','internal_module','module'].includes(node.parent.type)))safe=false;
     if(declaration&&!safe)unmodeled=true;hadDynamic ||=dynamic(node,grammar);
     if(declaration){const {name,kind}=declaration;const n=name.text;next=[...parents,n];const base=digest(JSON.stringify([path,grammar,parents,n,kind]));
      const signature=grammar==='python'?'':node.childForFieldName('parameters')?.text??'';
      const identity=base+(signature?'.s'+digest(signature):'');const id='@symbol.s'+identity;
      const entry:Subject={id,kind,scope:file.scope,digest:digest(node.text),path,name:n,qualifiedName:next.join('.'),language:grammar,line:name.startPosition.row+1,column:name.startPosition.column+1};
      if(safe){const prior=all.get(id);if(prior)prior.push(entry);else all.set(id,[entry]);}
     }else if(['lambda','arrow_function','function_expression','generator_function','class','ERROR'].includes(node.type)||Object.hasOwn(namedKinds,node.type)&&!(grammar==='python'&&node.type==='module')){if(node.parent?.type!=='variable_declarator'){safe=false;unmodeled=true;}}
     for(let i=node.namedChildCount-1;i>=0;i--){const child=node.namedChild(i);if(child)stack.push({node:child,parents:next,identitySafe:safe});}
    }
    if(tree.rootNode.hasError)note('syntax_recovery','Recovered syntax; additional declarations may be missing.');
    if(hadDynamic)note('dynamic_binding','Detected a reflective or computed call; bindings were not resolved.');
    if(unmodeled)note('symbol_identity_limit','Some declaration forms or anonymous scopes have no stable syntactic identity.');
    for(const matches of all.values())if(matches.length===1)symbols.push(matches[0]);else note('ambiguous_symbol','Duplicate syntactic identities were not bound to an intent.');
   }finally{tree.delete();}
  }}finally{parser.delete();}
 const subjects=[...inventory.subjects,...symbols].sort((a,b)=>sort(a.id,b.id));
 return {snapshot:{...inventory,subjects,revision:digest(JSON.stringify(subjects))},limits};
}
