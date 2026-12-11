import catalog from './model-capabilities.json';
import {isAgyCliAddress} from './providers';
export type ReasoningEffort = 'none'|'low'|'medium'|'high'|'max';
export const reasoningLabels:Record<ReasoningEffort,string>={none:'关闭',low:'低',medium:'中',high:'高',max:'极高'};
export type ReasoningLevel={value:ReasoningEffort|null;label:string;model?:string};
const suffixEffort=(model:string):{family:string;value:ReasoningEffort}|undefined=>{
 const match=model.match(/-(minimal|low|medium|high|max)$/i);
 if(!match)return;
 const value=match[1].toLowerCase()==='minimal'?'low':match[1].toLowerCase() as ReasoningEffort;
 return {family:model.slice(0,-match[0].length).toLowerCase(),value};
};

export function modelCapability(model:string,endpoint:string){
 let host:string;
 try{host=new URL(endpoint).hostname}catch{return undefined}
 return catalog.models.find(item=>item.ids.includes(model.toLowerCase())&&item.hosts.includes(host));
}

export function reasoningLevels(model:string,endpoint:string,models:string[]=[]):ReasoningLevel[]{
 const defaults={value:null,label:'默认'};
 if(isAgyCliAddress(endpoint)){
  const current=suffixEffort(model);
  if(!current)return [defaults];
  const rank:ReasoningEffort[]=['low','medium','high','max'];
  const variants=new Map<ReasoningEffort,string>();
  for(const candidate of models){const suffix=suffixEffort(candidate);if(suffix?.family===current.family&&!variants.has(suffix.value))variants.set(suffix.value,candidate)}
  if(!variants.has(current.value))variants.set(current.value,model);
  return rank.filter(value=>variants.has(value)).map(value=>({value,label:reasoningLabels[value],model:variants.get(value)}));
 }
 let responses=false;
 try{responses=new URL(endpoint).pathname.replace(/\/+$/,'').endsWith('/responses')}catch{return [defaults]}
 const levels:ReasoningEffort[]=responses?(/^gpt-(6-astra|6\.1-sol)(?:-|$)/i.test(model)?['low','medium','high','max']:['none','low','medium','high','max']):modelCapability(model,endpoint)?.levels.map(level=>level.value as ReasoningEffort)??[];
 return [defaults,...levels.map(value=>({value,label:reasoningLabels[value]}))];
}
