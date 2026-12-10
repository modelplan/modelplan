// SPDX-License-Identifier: MIT
// D544: the wording of a pay-as-you-go API account (DeepSeek) on the cockpit: how it is paid and what its balance is
// measured against (the observed baseline, Pulse BalanceBasis.sinceTopUp). Strings live in study/rocket-r1/strings/host.js.
import type {WireAccount} from '../generated/wire.js';
import {ht} from './host-text.js';
import {isAPIAccount,moneyText} from './prototype-data-adapter.js';

export function apiPlanText(locale:'en'|'zh-CN'):string { return ht(locale,'host.apiPlan'); }
// "观测基准 ¥60.00 · 剩余 60%": the remaining share of the watched baseline, or null without a positive baseline.
export function apiBasisText(account:WireAccount,locale:'en'|'zh-CN'):string|null {
 const c=account.credits,balance=c?.balance,baseline=c?.baseline;
 if(!isAPIAccount(account)||!c||typeof balance!=='number'||!Number.isFinite(balance)||typeof baseline!=='number'||!Number.isFinite(baseline)||!(baseline>0))return null;
 const base=moneyText({...c,balance:baseline},locale),percent=Math.round(Math.min(Math.max(balance/baseline,0),1)*100);
 return ht(locale,'host.apiBasis',{base:base??'',percent});
}
// "本机自 12月1日 起观测": when the baseline peak was seen, or null when unknown.
export function apiBaselineSinceText(account:WireAccount,locale:'en'|'zh-CN'):string|null {
 const at=account.credits?.baselineSince?Date.parse(account.credits.baselineSince):NaN;
 if(!isAPIAccount(account)||!Number.isFinite(at))return null;
 return ht(locale,'host.apiBaselineSince',{date:new Intl.DateTimeFormat(locale,{month:'short',day:'numeric'}).format(at)});
}
