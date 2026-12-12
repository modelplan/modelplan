// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// Prototype buildCockpit markup; the fixed brand image is a CSS background so
// the private-content subtree retains its no-image privacy invariant.
import {headerRangeMarkup} from './header-range.js';
export function prototypeFrame(root:HTMLElement) {
  root.className='ck private-content';
  const t=(key:string):string=>({'port.shutterAria':'Porthole shutter','ck.settingsAria':'Settings','ck.detachAria':'Float as window','ck.closeAria':'Close','ck.tapeAria':'Record strip'}[key]??'');
  root.innerHTML=`<div class="ck-shell" aria-hidden="true"><i class="hull-crown"></i><i class="hull-upper"></i><i class="hull-cone"></i><i class="hull-lower"></i><i class="hull-record"></i><i class="ck-booster l"></i><i class="ck-booster r"></i></div>
  <header class="ck-head" data-role="title-bar">
    <i class="mp-title-edge" aria-hidden="true"></i>
    <span class="ck-brand"><span class="s6-brand-mark brand-mark" role="img" aria-label="ModelPlan"></span><span class="silk wordmark">Model<b>Plan</b></span></span>
    <span class="ck-lamp"></span>
    <button type="button" class="shutter-slider" data-shutter data-mat="part" aria-label="${t('port.shutterAria')}" aria-pressed="false"></button>
    ${headerRangeMarkup()}
    <button type="button" class="key" data-settings data-role="settings-control" data-mat="part" aria-label="${t('ck.settingsAria')}"></button>
    <button type="button" class="key detach-toggle" data-detach data-role="attachment-control" data-mat="part" aria-label="${t('ck.detachAria')}" aria-pressed="false"><span class="detach-glyph" aria-hidden="true"></span></button>
    <button type="button" class="key key-x" data-close data-role="close-control" data-mat="part" aria-label="${t('ck.closeAria')}"></button></header>
  <section class="ck-portrow">
    <div class="ck-port" data-mat="well"><div class="ck-field"></div><div class="hud" data-mat="glass"></div></div>
  </section>
  <section class="ck-eng" data-role="quota-panel"></section>
  <section class="ck-deck"><div class="dk-fad"><div class="fd-scale" aria-hidden="true"></div><div class="fd-chs"></div><div class="fd-bank"></div></div><div class="dk-mfd" data-role="screen"></div></section>
  <section class="ck-tape" data-role="session-timeline" data-mat="well" aria-label="${t('ck.tapeAria')}"></section>
  <div class="ck-afterglow" aria-hidden="true"></div><div class="ck-bells" aria-hidden="true"></div>`;
  const get=<T extends HTMLElement>(selector:string)=>root.querySelector<T>(selector)!;
  // The study fills ck-lamp separately with cautionView; no wire text enters it.
  const caution=document.createElement('button');caution.className='s6-alert caution';caution.dataset.caution='';caution.dataset.role='alert-control';caution.dataset.mat='part';caution.setAttribute('aria-label','Alert inactive');
  const label=document.createElement('span');label.textContent='ALERT';const lamp=document.createElement('i');lamp.className='activity';lamp.setAttribute('aria-hidden','true');caution.append(label,lamp);get('.ck-lamp').append(caution);
  return {engine:get<HTMLElement>('.ck-eng'),mfd:get<HTMLElement>('.dk-mfd'),hud:get<HTMLElement>('.hud'),tape:get<HTMLElement>('.ck-tape'),lamp,settings:get<HTMLButtonElement>('[data-settings]')};
}
