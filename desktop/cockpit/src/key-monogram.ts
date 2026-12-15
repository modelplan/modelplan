// SPDX-License-Identifier: MIT
// b8-owner-11: a subscription key without a vendor mark shows this white monogram in the mark's box, never a blank. It is the
// Dock's DockVendorFallback.mark (G3-32): the first two letters or digits of the name without its duplicate-account tag, the
// first upper-cased, so vendors sharing an initial stay apart (Ge, Gr).
export const keyMonogram=(name:string):string=>{
 const letters=[...(name.split(' · ')[0]??name)].filter(c=>/[\p{L}\p{N}]/u.test(c)).slice(0,2);
 return letters.length?letters[0]!.toUpperCase()+(letters[1]??''):'?';
};
