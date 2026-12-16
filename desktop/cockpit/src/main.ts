// SPDX-License-Identifier: MIT
import { CockpitBridge,type BridgeSource } from './bridge.js';
import { deckModel } from './deck-model.js';
import { createTESkin } from './skins/te/index.js';
import { mountTEPanel } from './skins/te/panels.js';
import { createRocketSkin } from './skins/rocket/index.js';
import { newsClock } from './news-clock.js';
import { bindTEKeyboardHelp } from './te-keyboard-help.js';
declare global {interface Window {modelPlanCockpit?:{receive(raw:string):boolean;clear(raw:string):boolean;state(pageId?:string):string;reject():string};webkit?:{messageHandlers?:{cockpit?:{postMessage(message:string):void}}}}}
const url=new URL(location.href),pageId=url.searchParams.get('pageId');
const origin=url.protocol==='modelplan-cockpit:'&&url.hostname==='bundle'?'modelplan-cockpit://bundle':url.protocol==='http:'&&url.hostname==='127.0.0.1'?url.origin:null;
const root=document.getElementById('cockpit'),panel=url.searchParams.get('panel');
if(pageId&&origin&&root&&window.top===window&&url.searchParams.get('skin')==='te'&&(panel==='about'||panel==='subscriptions'||(panel==='settings'&&url.protocol==='http:'))) {
  const host = window.webkit as { messageHandlers?: {
    tePanel?: { postMessage(message: string): void };
    tePanelReady?: { postMessage(message: string): void };
  } } | undefined;
  const hostChrome = url.searchParams.get('chrome') === 'host';
  Object.defineProperty(window, 'modelPlanTEPanel', {
    value: mountTEPanel(root, panel, message => host?.messageHandlers?.tePanel?.postMessage(message), hostChrome),
  });
  host?.messageHandlers?.tePanelReady?.postMessage(JSON.stringify({ action: 'ready' }));
} else if(pageId&&origin&&root&&window.top===window) {
  let bridge:CockpitBridge;
  // Spec 1.3 / D695: the native Glance window loads the TE page with form=glance (same renderer as the Deck).
  const isTE=url.searchParams.get('skin')==='te';
  const form=url.searchParams.get('form')==='glance'?'glance':'deck';
  // P2-22: the native shell's page (te-hardware v1). No host asks for it yet; P2-23 does, behind its own switch.
  const native=isTE&&form==='deck'&&url.searchParams.get('hardware')==='native';
  const te=isTE?createTESkin(form,native?{frame:frame=>bridge.hardwareFrame(frame)}:undefined):undefined;
  const skin=te??createRocketSkin();
  const mounted=skin.mount(root,{
    action:(action,tool,sources)=>bridge.action(action,tool,sources),
    acknowledge:ids=>bridge.acknowledgeCautions(ids),
    pin:ids=>bridge.pinModels(ids),
    plugins:{state:state=>bridge.pluginsEdit(state),running:ids=>bridge.pluginsRunning(ids),close:id=>bridge.pluginClose(id)},
  });
  const post=(message:string)=>window.webkit?.messageHandlers?.cockpit?.postMessage(message);
  bridge=new CockpitBridge(pageId,origin,post,{...mounted.view,hardware:te?.hardware,render:(data,now)=>skin.render(deckModel(data,now))},()=>crypto.randomUUID());
  // D466: first looks go to the host's shared news clock (#1289), when the host keeps one.
  newsClock.onLook((events,at)=>{bridge.newsLook(events,at);});
  const source:BridgeSource=Object.freeze({origin,isMainFrame:true});
  const listeners=new AbortController();
  root.addEventListener('cockpit-deadline',()=>bridge.deadlineChanged(),{signal:listeners.signal});
  if (isTE && url.searchParams.get('form') !== 'glance') bindTEKeyboardHelp(root, listeners.signal);
  // P2-29 will supply unread records directly. Until then the existing TE reminder key owns this state.
  let reportedUnread: boolean | undefined;
  const unreadObserver = isTE ? new MutationObserver(() => {
    const raw = root.querySelector<HTMLElement>('[data-role="te-alert"]')?.dataset.unread;
    if (raw === undefined) return;
    const unread = Number(raw) > 0;
    if (reportedUnread !== unread && bridge.reportReminderUnread(unread)) reportedUnread = unread;
  }) : undefined;
  unreadObserver?.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-unread'] });
  const dispose=()=>{unreadObserver?.disconnect();listeners.abort();newsClock.onLook(null);mounted.dispose();bridge.unload();delete window.modelPlanCockpit;};
  window.modelPlanCockpit=Object.freeze({
    receive(raw:string){try{return bridge.receive(raw,source);}finally{if(bridge.disposed)dispose();}},
    clear(raw:string){try {
      const accepted = bridge.clear(raw, source);
      if (accepted) reportedUnread = undefined;
      return accepted;
    } finally {if(bridge.disposed)dispose();}},
    // Recovery contract: the host's correlated health probe names its page; another page (a replaced one) never
    // answers for it. Without an argument the state is reported as before.
    state(expected?:string){return expected!==undefined&&(typeof expected!=='string'||expected.toLowerCase()!==pageId.toLowerCase())?'mismatch':bridge.state;},
    reject(){return bridge.lastReject;},
  });
  document.addEventListener('visibilitychange',()=>bridge.documentHidden(document.hidden),{signal:listeners.signal});
  window.addEventListener('pagehide',dispose,{signal:listeners.signal});
  // No URL or file navigation can be requested by page controls.
  document.addEventListener('click',event=>{if((event.target as Element).closest('a'))event.preventDefault();},{signal:listeners.signal});
  document.addEventListener('submit',event=>event.preventDefault(),{signal:listeners.signal});
  bridge.documentHidden(document.hidden);bridge.ready();
}
