// SPDX-License-Identifier: MIT
// Maps published public model data to the launch-field scene's model shape. No personal data.
import {rocketColour,NEUTRAL} from './livery.js';
export interface PublishedEffort {readonly effort:string;readonly label:string;readonly star?:boolean;readonly ability?:number|null;readonly cost?:number|null;readonly time?:number|null;readonly provisional?:boolean}
export interface PublishedModel {readonly id:string;readonly name:string;readonly developerId:string;readonly recommended:string;readonly efforts:readonly PublishedEffort[]}
export type FieldRow=readonly [string,number,number,number];
export interface FieldModel {readonly id:string;readonly name:string;readonly short:string;readonly dev:string;readonly colour:string;readonly rec:string;readonly e:readonly FieldRow[];readonly sel:FieldRow;readonly reportedEffort:null;readonly previewEffort:null;
 /** The displayed row is a tentative (provisional) effort: it is not compared across models (D637 star answer 4). */
 readonly provisional:boolean;
 /** Published effort key to the row label it is printed as: a session reports the key ("high"), a row names its label ("High"). */
 readonly labels:Readonly<Record<string,string>>}
export const FIELD_LIMIT=10;
// The scene's own developer keys; anything else takes the neutral rocket.
const developers:Readonly<Record<string,{dev:string;colour:string}>>={openai:{dev:'openai',colour:rocketColour('openai')},anthropic:{dev:'anthropic',colour:rocketColour('anthropic')},zhipuai:{dev:'zhipu',colour:rocketColour('zhipuai')},zhipu:{dev:'zhipu',colour:rocketColour('zhipuai')}};
/** `short` names the model on narrow surfaces (callers pass the study's shortLabel); the default keeps the full name. */
export function fieldModel(m:PublishedModel,short:(name:string)=>string=name=>name):FieldModel|null {
 const rows:FieldRow[]=[],labels:Record<string,string>={},source=new Map<FieldRow,PublishedEffort>();let star:FieldRow|null=null,top:FieldRow|null=null;
 for(const e of m.efforts){
  if(e.ability==null||e.cost==null)continue;
  const row:FieldRow=[e.label||e.effort,e.ability,e.cost,e.time??0];rows.push(row);labels[e.effort]=row[0];source.set(row,e);
  if(e.star||e.effort===m.recommended)star=star??row;
  if(!top||row[1]>top[1]||(row[1]===top[1]&&row[2]<top[2]))top=row;
 }
 // No ★: the highest published effort is shown (the website's effortFor), and no ★ is drawn (rec stays empty).
 const sel=star??top;if(!sel)return null;
 const developer=Object.hasOwn(developers,m.developerId)?developers[m.developerId]!:{dev:m.developerId,colour:NEUTRAL};
 return {id:m.id,name:m.name,short:short(m.name),dev:developer.dev,colour:developer.colour,rec:star?star[0]:'',e:rows,sel,provisional:source.get(sel)?.provisional===true,reportedEffort:null,previewEffort:null,labels};
}
/** The rockets to fly: the chosen IDs in publication order, never more than the field's limit. */
export function fieldFleet(models:readonly FieldModel[],chosen:ReadonlySet<string>):FieldModel[] {
 return models.filter(m=>chosen.has(m.id)).slice(0,FIELD_LIMIT);
}

/** WP-22 (D298): one effort in the launch-field component's tuple shape: label, ability, cost ratio, time ratio (null =
 * unknown), time estimated. */
export type WindowEffort=[string,number,number,number|null,boolean];
/** WP-22 (D298): a published model in the launch-field component's WindowModel shape (component 1.2.0). Public data only:
 * the component computes verdicts, grades fuel and picks the vehicle itself, and derives the site slug from the name, so
 * no slug, fuel, racer or shape is sent. */
export interface WindowModel {readonly id:string;readonly name:string;readonly dev:string;readonly colour:string;readonly rec:string|null;readonly e:WindowEffort[];readonly sel:WindowEffort|null}
/** The published effort that supplies the displayed row (and so the index the component prints): the ★ effort when it
 * has both ability and cost, else the first effort that has them. Efforts without either are never shown. */
function displayedEffort(m:PublishedModel):PublishedEffort|null {
 const shown=m.efforts.filter(x=>x.ability!=null&&x.cost!=null);
 return shown.find(x=>x.star||x.effort===m.recommended)??shown[0]??null;
}
export function windowModel(m:PublishedModel):WindowModel|null {
 const e:WindowEffort[]=[];let star:WindowEffort|null=null,sel:WindowEffort|null=null;const source=displayedEffort(m);
 for(const x of m.efforts){
  if(x.ability==null||x.cost==null)continue;
  const row:WindowEffort=[x.label||x.effort,x.ability,x.cost,x.time??null,false];e.push(row);
  if(x.star||x.effort===m.recommended)star=star??row;
  if(x===source)sel=row;
 }
 if(!sel)return null;
 return {id:m.id,name:m.name,dev:m.developerId,colour:rocketColour(m.developerId),rec:star?star[0]:null,e,sel};
}
/** The ids whose displayed index is provisional: the flag comes from the same effort that supplies the displayed row
 * (macrevb-1062-4), so a dropped provisional ★ never marks a nonprovisional fallback row. */
export function provisionalIds(models:readonly PublishedModel[]):string[] {
 return models.filter(m=>displayedEffort(m)?.provisional===true).map(m=>m.id);
}
