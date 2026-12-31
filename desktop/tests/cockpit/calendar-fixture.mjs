// SPDX-License-Identifier: MIT
// The Deck owns the tape and Alerts. Exercise the calendar component in isolation
// in WebKit, using the same display, clock and language as the Deck.
export async function mountCalendar(page,data,locale,range){
 await page.evaluate(async({data,locale,range})=>{
  const {calendarModel}=await import('/src/calendar-model.js');
  const {paintCalendarPage}=await import('/src/calendar-page.js');
  const {setLanguage}=await import('/shared/runtime/i18n.js');
  setLanguage(locale);
  const root=document.querySelector('#cockpit');
  const panel=document.createElement('div');
  panel.style.cssText='position:fixed;inset:0;margin:auto;width:380px;height:310px;background:#0d1015;z-index:10000';
  root.after(panel);
  panel.style.setProperty('--f-lcd',getComputedStyle(root).getPropertyValue('--f-lcd'));
  const options={locale,range,filter:null,filterName:null,day:0,pickDay:()=>draw()};
  function draw(){paintCalendarPage(panel,calendarModel(data,Date.now()),options);}
  window.redrawCalendar=change=>{
   if(change.type==='shell')options.range=change.range;
   if(change.type==='display')data=change.data;
   draw();
  };
  await document.fonts.load('10px "JetBrains Mono"');
  draw();
  await document.fonts.ready;
  draw();
 },{data,locale,range});
 return page.locator('.cal-page');
}

// The newest live phase is the one represented by the solid or hollow mark.
export async function keyNews(page,data){
 return page.evaluate(async data=>{
  const {cockpitMembers}=await import('/src/members.js');
  const {newsLive}=await import('/src/news-clock.js');
  const {shownEvent}=await import('/src/reset-events.js');
  const {stateOf}=await import('/src/reset-evidence.js');
  const {remindsAttention}=await import('/src/reset-lifecycle.js');
  const member=cockpitMembers(data)[0],now=Date.now();
  const live=data.details.resetEvents.filter(e=>newsLive(e,data,now,member)&&remindsAttention(stateOf(data,member,e,now).stage));
  return shownEvent(live)?.status??null;
 },data);
}
