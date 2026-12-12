export type ModelKind = 'answer' | 'jev';
type Provider = {value: string; label: string; url: string};

export const providers: Record<ModelKind, Provider[]> = {
 answer: [
  {value:'openai',label:'OpenAI',url:'https://api.openai.com/v1'},
  {value:'deepseek',label:'DeepSeek',url:'https://api.deepseek.com'},
  {value:'glm',label:'GLM',url:'https://open.bigmodel.cn/api/paas/v4'},
  {value:'openrouter',label:'OpenRouter',url:'https://openrouter.ai/api/v1'},
  {value:'302',label:'302.AI',url:'https://api.302ai.cn/v1'},
  {value:'agy',label:'agy CLI',url:'wsl agy'},
  {value:'custom',label:'自定义',url:''},
 ],
 jev: [
  {value:'zleap',label:'Zleap',url:'https://api.zleap.com/v1'},
  {value:'openai',label:'OpenAI',url:'https://api.openai.com/v1/decisions'},
  {value:'302',label:'302.AI',url:'https://api.302ai.cn/typesafeai/v1'},
  {value:'openrouter',label:'OpenRouter',url:'https://openrouter.ai/api/alpha/decisions'},
  {value:'official',label:'Typesafe',url:'https://api.typesafe.ai/v1'},
  {value:'custom',label:'自定义',url:''},
 ],
};

function commandBase(token: string): string {
 return token.replace(/^.*[\\/]/, '').toLowerCase();
}

export function isAgyCliAddress(address?: string | null): boolean {
 const trimmed = typeof address === 'string' ? address.trim() : '';
 if (!trimmed) return false;
 if (/^cli:\/\//i.test(trimmed)) return trimmed.slice(6).trim().length > 0;
 if (/^https?:\/\//i.test(trimmed)) return false;
 const tokens = trimmed.split(/\s+/);
 const first = commandBase(tokens[0] ?? '');
 if (first === 'agy' || first === 'agy.exe') return true;
 if (first === 'wsl' || first === 'wsl.exe') {
  return tokens.slice(1).some(token => {
   const base = commandBase(token);
   return base === 'agy' || base === 'agy.exe';
  });
 }
 return false;
}

export function providerFor(kind: ModelKind, address: string): string {
 if (kind === 'answer' && isAgyCliAddress(address)) return 'agy';
 let url: URL;
 try { url = new URL(address); } catch { return 'custom'; }
 if (['api.302.ai','api.302ai.cn'].includes(url.hostname)) return '302';
 return providers[kind].find(provider=>provider.url && /^https?:\/\//i.test(provider.url) && new URL(provider.url).hostname===url.hostname)?.value ?? 'custom';
}

export function sameProviderOrigin(a: string, b: string): boolean {
 if (isAgyCliAddress(a) && isAgyCliAddress(b)) return true;
 try { return new URL(a).origin===new URL(b).origin; } catch { return false; }
}

export function answerSecretSlot(address: string): string {
 if (isAgyCliAddress(address)) return 'answer:agy';
 let url: URL;
 try { url = new URL(address); } catch { return 'answer:custom:'; }
 const host = url.hostname.toLowerCase();
 if (host.includes('deepseek')) return 'answer:deepseek';
 if (host === 'api.openai.com') return 'answer:openai';
 if (host.includes('anthropic')) return 'answer:anthropic';
 if (host.includes('openrouter')) return 'answer:openrouter';
 if (host.includes('302.ai') || host.includes('302ai.cn')) return 'answer:302';
 if (host.includes('bigmodel.cn')) return 'answer:glm';
 if (host.includes('googleapis.com') || host.includes('generativelanguage')) return 'answer:google';
 const hostPort = url.port ? `${host}_${url.port}` : host;
 return `answer:custom:${hostPort.replace(/[^a-z0-9]/g, '_')}`;
}

export function providerKeySlot(kind:ModelKind,address:string):string{return kind==='answer'?answerSecretSlot(address):`${kind}:${providerFor(kind,address)}`}
