// SPDX-License-Identifier: MIT
// Facts the surfaces ask the generated provider descriptor for, so no surface names a provider id (#2107).
import {providerCatalogue} from '../generated/providers.js';

type Provider={readonly id:string;readonly en:string;readonly zh:string;readonly routeIds:readonly string[];readonly consentScopes:readonly string[]};
const providers:readonly Provider[]=providerCatalogue.providers;
const routeOwner=(route:string)=>providers.find(provider=>provider.routeIds.includes(route))?.id;

/** The owner of the GLM key route. Its refused sign-in is a refused key: its own sign-in ends as login_expired. */
export const glmKeyRowID=routeOwner('zai.manual_key');
/** The tool that reads a subscription with plan-wide peak windows itself (D328). */
export const planWidePeakRowID=glmKeyRowID;
/** The consent scopes a tool declares; none for an id the descriptor does not name. */
/** P2-44: what the no-tool block lists, from the descriptors, so no tool that has a route reads as unsupported. */
export const localToolNames=(locale:'en'|'zh-CN'):readonly string[]=>providers
  .filter(provider=>provider.routeIds.some(route=>!route.endsWith('.api_key'))).map(provider=>locale==='en'?provider.en:provider.zh);
export const keyToolNames=(locale:'en'|'zh-CN'):readonly string[]=>providers
  .filter(provider=>provider.consentScopes.some(scope=>scope.endsWith('.account_usage.api_key'))).map(provider=>locale==='en'?provider.en:provider.zh);
export const consentScopesOf=(tool:string):readonly string[]=>providers.find(provider=>provider.id===tool)?.consentScopes??[];
/** #4290: whether a tool is read with a key. */
export const readWithKey=(tool:string):boolean=>consentScopesOf(tool).some(scope=>scope.endsWith('.account_usage.api_key'));
