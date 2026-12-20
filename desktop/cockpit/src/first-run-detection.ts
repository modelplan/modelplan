// SPDX-License-Identifier: MIT
// b8-owner-55 (D549): the host's `detected` message, checked on its own (the bridge imports this without any page text).
export type QuotaLocation = 'runtime' | 'status' | 'saved-login';
export interface DetectedTool {
 readonly id:string;readonly name:string;readonly detected:boolean;
 readonly quotaSources?: readonly ('runtime'|'status')[];
 readonly historyConsentPending?: boolean;
 readonly quotaLocations?: readonly QuotaLocation[];
}
/** Tool ids the host may send: the engine's lowercase tool keys. */
export const TOOL_ID=/^[a-z0-9][a-z0-9_-]{0,31}$/;
const CONTROL=/[\x00-\x1f\x7f]/;
/** The host's list, checked: at most 32 tools, unique lowercase ids, a short printable name. */
export function validDetection(v:unknown):v is DetectedTool[]{
 if(!Array.isArray(v)||v.length>32)return false;
 const ids=new Set<string>();
 for(const x of v){
  if(!x||typeof x!=='object'||Array.isArray(x))return false;
  const keys=Object.keys(x);
  if(!['detected','id','name'].every(key=>keys.includes(key))||
    keys.some(key=>!['detected','id','name','quotaSources','quotaLocations','historyConsentPending'].includes(key)))return false;
  const {id,name,detected,quotaSources,quotaLocations,historyConsentPending}=x as Record<string,unknown>;
  if(typeof id!=='string'||!TOOL_ID.test(id)||ids.has(id)||typeof detected!=='boolean'||typeof name!=='string'||!name.trim()||name.length>48||CONTROL.test(name))return false;
  if(quotaSources!==undefined&&(!detected||!Array.isArray(quotaSources)||quotaSources.length>2||
    new Set(quotaSources).size!==quotaSources.length||quotaSources.some(source=>source!=='runtime'&&source!=='status')))return false;
  if(quotaLocations!==undefined&&(!detected||!Array.isArray(quotaLocations)||quotaLocations.length>3||
    new Set(quotaLocations).size!==quotaLocations.length||
    quotaLocations.some(location=>location!=='runtime'&&location!=='status'&&location!=='saved-login')))return false;
  if(historyConsentPending!==undefined&&(typeof historyConsentPending!=='boolean'||(historyConsentPending&&(!detected||id!=='antigravity'))))return false;
  ids.add(id);
 }
 return true;
}
