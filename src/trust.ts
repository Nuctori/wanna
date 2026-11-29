import {createPublicKey,verify} from 'node:crypto';
import {decodeReceipt} from './protocol.js';
import {InputError,type Policy,type Receipt} from './types.js';
import {json} from './workspace.js';

export interface ImportedReceipts {receipts:Receipt[];rejected:number}
/** The signature covers the original UTF-8 bytes, not a reconstructed JSON object. */
export function importReceipts(text:string, policy:Policy):ImportedReceipts {
 const receipts:Receipt[]=[];let rejected=0;const ids=new Set<string>();const lines=text.split(/\r?\n/u).filter(line=>line.trim());
 if(lines.length>10000)throw new InputError('too many receipt records');
 for(const line of lines){
  const raw=json(line);
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new InputError('expected receipt object');
  if(!Object.hasOwn(raw,'payload')){decodeReceipt(raw);rejected++;continue;}
  if(Object.keys(raw).length!==2||!Object.hasOwn(raw,'signature'))throw new InputError('invalid signed receipt envelope fields');
  const {payload,signature}=raw as Record<string,unknown>;
  if(typeof payload!=='string'||typeof signature!=='string'||!/^[a-zA-Z0-9+/]{86}==$/.test(signature))throw new InputError('invalid signed receipt envelope');
  const receipt=decodeReceipt(json(payload));const keys=policy.receiptKeys;
  const pem=keys&&Object.hasOwn(keys,receipt.provider)?keys[receipt.provider]:undefined;
  if(!pem||!policy.providers||!Object.hasOwn(policy.providers,receipt.provider)){rejected++;continue;}
  const key=createPublicKey(pem);if(key.asymmetricKeyType!=='ed25519')throw new InputError('receipt key must be Ed25519');
  if(!verify(null,Buffer.from(payload,'utf8'),key,Buffer.from(signature,'base64'))){rejected++;continue;}
  if(ids.has(receipt.id))throw new InputError('duplicate signed receipt id');ids.add(receipt.id);
  receipts.push(receipt);
 }
 return{receipts,rejected};
}
