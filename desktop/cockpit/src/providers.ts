// SPDX-License-Identifier: MIT
import {providers} from '../generated/providers.js';

export {providers};
export function provider(source:string|null|undefined) {
 if(!source)return undefined;
 const id=source.toLowerCase().replace(/^(native:|codexbar:)/,'');
 return providers.find(p=>p.id===id||(p.aliases as readonly string[]).includes(id));
}
