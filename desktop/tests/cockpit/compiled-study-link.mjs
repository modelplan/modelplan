// Links cockpit/study next to the tsc output (.tmp/compiled/study) so compiled pages can import the plain-JS study modules.
// Cockpit unit files run as parallel node --test processes: an existsSync+symlinkSync pair lets two of them both see "missing",
// and the loser dies at load with EEXIST. Create unconditionally and treat EEXIST as success (the link is the same one).
import {symlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export function linkCompiledStudy(){
 const link=fileURLToPath(new URL('../../cockpit/.tmp/compiled/study',import.meta.url));
 try{symlinkSync('../../study',link,'dir');}
 catch(e){if(e?.code!=='EEXIST')throw e;}
}
