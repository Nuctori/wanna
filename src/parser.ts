import {InputError,type Declaration,type Item,type SourceKind,type Kind} from './types.js';
const keywords=new Set('decision in why require delegate within open source warrant conclude from assuming basis evidence for kind subject via answer spec policy rule review proof test observation acceptance'.split(' '));
interface Token {kind:'word'|'text'|'punct'|'eof';value:string;at:number}
export function parse(text:string,file:string):Declaration[]{
 let at=0;function error(offset:number,msg:string):never{const before=text.slice(0,offset);throw new InputError(`${file}:${before.split('\n').length}:${offset-before.lastIndexOf('\n')}: ${msg}`);}
 function lex():Token{
  while(at<text.length){if(/\s/u.test(text[at])){at++;continue;}if(text.startsWith('//',at)){const end=text.indexOf('\n',at);at=end<0?text.length:end;continue;}break;}
  const start=at;if(at===text.length)return{kind:'eof',value:'',at};const ch=text[at];
  if('{}:;[],@.()'.includes(ch)){at++;return{kind:'punct',value:ch,at:start};}
  if(ch==='"'){at++;while(at<text.length){const c=text[at++];if(c==='\\'){at++;continue;}if(c==='"'){try{return{kind:'text',value:JSON.parse(text.slice(start,at)) as string,at:start};}catch{error(start,'invalid JSON string');}}}error(start,'unterminated string');}
  const word=/[A-Za-z_][A-Za-z0-9_-]*/y;word.lastIndex=at;const m=word.exec(text);if(!m)error(start,`unexpected ${JSON.stringify(ch)}`);at=word.lastIndex;return{kind:'word',value:m[0],at:start};
 }
 let token=lex();function yes(value:string){return token.kind!=='text'&&token.value===value;}function pop(){const t=token;token=lex();return t.value;}function eat(value:string){if(!yes(value))return false;pop();return true;}function expect(value:string){if(!eat(value))error(token.at,`expected ${value}`);}
 function id(){if(token.kind!=='word'||keywords.has(token.value))error(token.at,'expected non-keyword identifier');return pop();}function str(){if(token.kind!=='text')error(token.at,'expected JSON string');return pop();}
 function ref(){function segment(){if(token.kind!=='word')error(token.at,'expected reference segment');return pop();}expect('@');let name='@'+segment();while(eat('.'))name+='.'+segment();return name;}function refs(){expect('[');const result=[ref()];while(eat(','))result.push(ref());expect(']');return result;}
 function one<T extends string>(values:readonly T[]):T{const x=values.find(yes);if(x===undefined)error(token.at,`expected ${values.join(' | ')}`);pop();return x;}
 function field<T>(label:string,value:()=>T){expect(label);const x=value();expect(';');return x;}
 function tagged<T extends string>(values:readonly T[]){const kind=one(values);expect('(');const r=ref();expect(')');return{kind,ref:r};}
 function item():Item{const kind=one(['require','open','delegate'] as const);const name=id();if(kind==='delegate'){const within=eat('within')?refs():[];expect(';');return{kind,id:name,within};}expect(':');const value=str();expect(';');return{kind,id:name,text:value};}
 const result:Declaration[]=[];
 while(token.kind!=='eof'){
  const kind=one(['decision','warrant','evidence'] as const);const name=id();
  if(kind==='evidence'){expect('for');const claim=ref();expect('{');const method=field('kind',()=>one<Kind>(['proof','test','observation','acceptance']));const subject=field('subject',ref);const via=field('via',ref);expect('}');result.push({kind,id:name,claim,method,subject,via});continue;}
  expect('in');const scope=ref();expect('{');
  if(kind==='decision'){const why=yes('why')?field('why',str):undefined;const items=[item()];while(!yes('source'))items.push(item());const source=field('source',()=>tagged<SourceKind>(['answer','spec','policy']));expect('}');result.push({kind,id:name,scope,why,items,source});}
  else{const conclude=field('conclude',ref);const from=field('from',refs);const assuming=yes('assuming')?field('assuming',refs):[];const basis=field('basis',()=>tagged(['rule','review'] as const));expect('}');result.push({kind,id:name,scope,conclude,from,assuming,basis});}
 }
 return result;
}
