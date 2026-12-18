// Links cockpit/study and cockpit/shared next to the tsc output so compiled pages import the same plain-JS modules.
// Cockpit unit files run as parallel node --test processes: an existsSync+symlinkSync pair lets two of them both see "missing",
// and the loser dies at load with EEXIST. Create unconditionally and treat EEXIST as success (the link is the same one).
import {symlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export function linkCompiledStudy(){
 for(const dir of ['study','shared']){
  const link=fileURLToPath(new URL('../../cockpit/.tmp/compiled/'+dir,import.meta.url));
  try{symlinkSync('../../'+dir,link,'dir');}
  catch(e){if(e?.code!=='EEXIST')throw e;}
 }
}
