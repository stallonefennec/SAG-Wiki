// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from 'vitest';
import {mount, tick, unmount} from 'svelte';
import SettingsPanel from '../src/components/Settings.svelte';
import {answerSecretSlot, providerKeySlot} from '../src/lib/providers';
import type {Settings} from '../src/lib/types';

const {api} = vi.hoisted(()=>({api:vi.fn()}));
vi.mock('../src/lib/api',()=>({api}));

const baseSettings:Settings={
 answer:{url:'https://api.deepseek.com',model:'deepseek-chat',models:['deepseek-chat','deepseek-reasoner'],has_key:false},
 jev:{url:'https://api.302ai.cn/typesafeai/v1',model:'jev-latest',models:[],has_key:true},
 retrieval:{candidate_k:50,seed_k:10,expansion_term_limit:20,max_hops:1,top_k:10,chunk_chars:2200},
 theme:'light',start_page:'ask',editor_size:15,show_hidden:true,watch:true,excluded:[],timeout_secs:120,answer_context_tokens:65536,answer_output_tokens:0
};

let app:ReturnType<typeof mount>|undefined;
const answerCard=()=>document.querySelectorAll<HTMLElement>('.model-settings-card')[0];
const answerAddress=()=>answerCard().querySelector<HTMLInputElement>('input[type=url]')!;
const answerKeyInput=()=>answerCard().querySelector<HTMLInputElement>('input[type=password]')!;
const answerModelsInput=()=>answerCard().querySelector<HTMLTextAreaElement>('textarea')!;
const answerTrigger=()=>answerCard().querySelector<HTMLButtonElement>('.provider-field button')!;

async function input(element:HTMLInputElement|HTMLTextAreaElement,text:string){
 element.value=text;
 element.dispatchEvent(new Event('input',{bubbles:true}));
 await tick();
}

async function chooseAnswer(id:string){
 answerTrigger().dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
 await vi.waitFor(()=>expect(document.querySelector(`[role=option][data-value="${id}"]`)).not.toBeNull());
 document.querySelector(`[role=option][data-value="${id}"]`)!.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'mouse'}));
 await tick();
}

async function setup(settings=baseSettings){
 const onSave=vi.fn().mockResolvedValue(undefined);
 app=mount(SettingsPanel,{target:document.body,props:{value:structuredClone(settings),initial:'models',onClose:()=>{},onSave}});
 await tick();
 return onSave;
}

async function save(){
 document.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
 await tick();
}

afterEach(async()=>{
 if(app)await unmount(app);
 app=undefined;
 document.body.innerHTML='';
 api.mockReset();
});

it('切换 agy 到 DeepSeek 再返回时能按供应商槽位恢复已输入的密钥',()=>{
 const agy=providerKeySlot('answer','wsl agy');
 const agyCli=providerKeySlot('answer','cli://wsl agy');
 const deepseek=providerKeySlot('answer','https://api.deepseek.com/v1');
 const saved:Record<string,string>={[agy]:'cli-only',[deepseek]:'deepseek-secret'};
 expect(agy).toBe('answer:agy');
 expect(agyCli).toBe('answer:agy');
 expect(answerSecretSlot('https://api.deepseek.com')).toBe('answer:deepseek');
 expect(agy).not.toBe(deepseek);
 expect(saved[deepseek]).toBe('deepseek-secret');
 expect(saved[agy]).toBe('cli-only');
});

it('DeepSeek 输入密钥后切到 agy CLI（含 cli://）再切回 DeepSeek，保留密钥与模型列表',async()=>{
 const onSave=await setup();
 await input(answerKeyInput(),'sk-deepseek-live');
 await chooseAnswer('agy');
 expect(answerAddress().value).toBe('wsl agy');
 expect(answerModelsInput().value).toBe('auto');

 await input(answerAddress(),'cli://wsl agy');
 await chooseAnswer('deepseek');
 expect(answerAddress().value).toBe('https://api.deepseek.com');
 expect(answerKeyInput().value).toBe('sk-deepseek-live');
 expect(answerModelsInput().value).toBe('deepseek-chat\ndeepseek-reasoner');

 await save();
 expect(onSave).toHaveBeenCalledTimes(1);
 expect(onSave.mock.calls[0][1]).toBe('sk-deepseek-live');
 expect(onSave.mock.calls[0][0].answer).toMatchObject({
  url:'https://api.deepseek.com',
  models:['deepseek-chat','deepseek-reasoner']
 });
});

it('DeepSeek 已保存密钥后切到 agy CLI 保存并重开设置，再切回 DeepSeek 时自动识别已保存密钥并允许免重填测试与保存',async()=>{
 const savedAfterAgy:Settings={
  ...baseSettings,
  answer:{url:'cli://wsl agy',model:'auto',models:['auto'],has_key:false},
  saved_answer_providers:['answer:deepseek']
 };
 const onSave=await setup(savedAfterAgy);
 expect(answerTrigger().textContent).toContain('agy CLI');

 await chooseAnswer('deepseek');
 expect(answerAddress().value).toBe('https://api.deepseek.com');
 expect(answerKeyInput().value).toBe('');
 expect(answerKeyInput().placeholder).toBe('已保存在本机；留空保持原密钥');
 expect(answerCard().textContent).toContain('移除保存的密钥');

 api.mockResolvedValue('连接成功');
 answerCard().querySelector<HTMLButtonElement>('.settings-model-test')!.click();
 await vi.waitFor(()=>expect(api).toHaveBeenCalledWith('test_model',expect.objectContaining({
  kind:'answer',
  key:'',
  config:expect.objectContaining({url:'https://api.deepseek.com'})
 })));

 await save();
 expect(onSave).toHaveBeenCalledTimes(1);
 expect(onSave.mock.calls[0][0].answer.url).toBe('https://api.deepseek.com');
 expect(onSave.mock.calls[0][1]).toBe('');
});

it('检测到本机 Codex 登录态时，切到 OpenAI 允许留空直接测试与保存且不误显移除按钮',async()=>{
 const withCodex:Settings={
  ...baseSettings,
  answer:{url:'https://api.deepseek.com',model:'deepseek-chat',models:['deepseek-chat'],has_key:true},
  saved_answer_providers:['answer:deepseek'],
  local_openai_auth:true
 };
 const onSave=await setup(withCodex);

 await chooseAnswer('openai');
 expect(answerAddress().value).toBe('https://api.openai.com/v1');
 expect(answerKeyInput().value).toBe('');
 expect(answerKeyInput().placeholder).toContain('本机 Codex 登录态');
 expect(answerCard().textContent).toContain('~/.codex/auth.json');
 expect(answerCard().textContent).not.toContain('移除保存的密钥');

 api.mockResolvedValue('连接成功');
 answerCard().querySelector<HTMLButtonElement>('.settings-model-test')!.click();
 await vi.waitFor(()=>expect(api).toHaveBeenCalledWith('test_model',expect.objectContaining({
  kind:'answer',
  key:'',
  config:expect.objectContaining({url:'https://api.openai.com/v1'})
 })));

 await save();
 expect(onSave).toHaveBeenCalledTimes(1);
 expect(onSave.mock.calls[0][0].answer.url).toBe('https://api.openai.com/v1');
 expect(onSave.mock.calls[0][1]).toBe('');
});

it('未检测到本机 Codex 登录态时，从已保存 DeepSeek 切到 OpenAI 仍要求填写 API 密钥',async()=>{
 const withoutCodex:Settings={
  ...baseSettings,
  answer:{url:'https://api.deepseek.com',model:'deepseek-chat',models:['deepseek-chat'],has_key:true},
  saved_answer_providers:['answer:deepseek'],
  local_openai_auth:false
 };
 const onSave=await setup(withoutCodex);

 await chooseAnswer('openai');
 expect(answerAddress().value).toBe('https://api.openai.com/v1');
 expect(answerKeyInput().placeholder).toBe('填写 API 密钥');

 await save();
 expect(onSave).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('切换供应商后，请填写对应的 API 密钥。');
});
