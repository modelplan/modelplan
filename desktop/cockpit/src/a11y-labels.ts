// SPDX-License-Identifier: MIT
// Accessible names that depend on evidence, kept pure (the caller supplies the string lookup) so tests can drive them in both locales.
export type Say=(key:string)=>string;

// A fader's session lamp names when its sessions were last observed. A live observation is not a retained quota reading,
// so the label is a neutral timestamp; "Stale" is reserved for retained readings (host.readingIsNotCurrent).
export function faderLampLabel(say:Say,locale:string,base:string,latestObservedMs:number|null):string{
 const latest=latestObservedMs===null?'':new Date(latestObservedMs).toLocaleString(locale);
 return base+' · '+say('host.observedAt')+(latest?' '+latest:'');
}

export type SessionCoverage='local-last-seen'|'recording-off'|'unavailable'|string;
// The tape's name: missing evidence, recording turned off and a readable ledger with no session are three different facts.
export function tapeLabel(say:Say,coverage:SessionCoverage,sessionCount:number):string{
 if(coverage==='recording-off')return say('host.sessionRecordingOff');
 if(coverage!=='local-last-seen')return say('host.sessionDataUnavailable');
 return say(sessionCount===0?'host.noSessions':'host.lastSeenSessions');
}
