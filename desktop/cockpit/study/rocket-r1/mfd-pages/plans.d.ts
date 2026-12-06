import type {Page} from './pages.js';
export const plans:Page;
export const AUTO_EXPAND_BELOW:number;
export function subjectOf(data:{accounts:readonly {id:string}[]},ui:{scope:string|null}):{id:string}|null;
type ChipUi={now:number;lang:string};
/** b8-owner-45: the banked-reset chip; count undefined = nothing reported, null = reported but unknown, 0 = none (no chip). */
export function bankedChip(count:number|null|undefined,times:readonly number[],ui:ChipUi):string;
export function creditsChipHtml(balance:number|null,readAt:number|null,drawing:boolean,ui:ChipUi,ageMin:number|null,saidDrawing?:boolean):string;
export function reserveRowHtml(chips:string):string;
