// SPDX-License-Identifier: MIT
// Every provider mark comes from one table (#2987): the generated provider descriptor's logoKey. A surface asks here by
// whatever name its row carries (tool id, alias or vendor key); only a name no provider declares has no mark.
import {providerCatalogue} from '../generated/providers.js';

type Provider={readonly id:string;readonly brandKey:string;readonly logoKey:string;readonly aliases:readonly string[]};
const providers:readonly Provider[]=providerCatalogue.providers;
const logoKeys:ReadonlyMap<string,string>=new Map(providers.flatMap(p=>
 [p.id,p.brandKey,...p.aliases].filter(Boolean).map(name=>[name,p.logoKey] as const)));
// The bundle's file (assets/brands/, build.mjs) where it is not <logoKey>.svg: white variants and the raster marks.
const files:Readonly<Record<string,string>>={openai:'openai-white.svg',kimi:'kimi-white.svg',antigravity:'antigravity.png',droid:'droid.png'};

/** The mark's file under assets/brands/, or undefined for a name no provider declares. */
export const providerMarkFile=(name:string):string|undefined=>{
 const logo=logoKeys.get(name);
 return logo===undefined?undefined:Object.hasOwn(files,logo)?files[logo]:logo+'.svg';
};
/** The same mark for the rocket skin, whose per-mark sizing (cockpit.css) knows Claude's by this second name. */
export const engineMarkFile=(name:string):string|undefined=>{
 const file=providerMarkFile(name);
 return file==='claude.svg'?'claude-rounded.svg':file;
};
