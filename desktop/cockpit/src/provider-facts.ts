// SPDX-License-Identifier: MIT
// Facts the surfaces ask the generated provider descriptor for, so no surface names a provider id (#2107).
import {providerCatalogue} from '../generated/providers.js';

type Provider={readonly id:string;readonly routeIds:readonly string[];readonly consentScopes:readonly string[]};
const providers:readonly Provider[]=providerCatalogue.providers;
const routeOwner=(route:string)=>providers.find(provider=>provider.routeIds.includes(route))?.id;

/** The tool whose established subscription the engine keeps as a column with no reading (ZCode's sign-in). */
export const unavailableSlotRowID=routeOwner('zcode.signin');
/** The tool that reads a subscription with plan-wide peak windows itself (D328): the owner of the GLM key route. */
export const planWidePeakRowID=routeOwner('zai.manual_key');
/** The consent scopes a tool declares; none for an id the descriptor does not name. */
export const consentScopesOf=(tool:string):readonly string[]=>providers.find(provider=>provider.id===tool)?.consentScopes??[];
