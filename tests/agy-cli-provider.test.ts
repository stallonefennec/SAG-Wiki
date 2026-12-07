// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from 'vitest';
import {mount, tick, unmount} from 'svelte';
import SettingsPanel from '../src/components/Settings.svelte';
import {isAgyCliAddress, providerFor, sameProviderOrigin} from '../src/lib/providers';
import type {Settings} from '../src/lib/types';

const {api} = vi.hoisted(()=>({api:vi.fn()}));
vi.mock('../src/lib/api',()=>({api}));

const baseSettings:Settings={
 answer:{url:'https://api.302.ai/v1',model:'first',models:['first'],has_key:true},
 jev:{url:'https://api.302ai.cn/typesafeai/v1',model:'jev-latest',models:[],has_key:true},
 retrieval:{candidate_k:50,seed_k:10,expansion_term_limit:20,max_hops:1,top_k:10,chunk_chars:2200},
 theme:'light',start_page:'ask',editor_size:15,show_hidden:true,watch:true,excluded:[],timeout_secs:120,answer_context_tokens:65536,answer_output_tokens:0
};

let app:ReturnType<typeof mount>|undefined;
const answerCard=()=>document.querySelectorAll<HTMLElement>('.model-settings-card')[0];
const answerAddress=()=>answerCard().querySelector<HTMLInputElement>('input[type=url]')!;
const answerTrigger=()=>answerCard().querySelector<HTMLButtonElement>('.provider-field button')!;

async function input(element:HTMLInputElement,text:string){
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

afterEach(async()=>{
 if(app)await unmount(app);
 app=undefined;
 document.body.innerHTML='';
 api.mockReset();
});

it('识别 agy CLI 与 Windows wsl agy 命令并忽略普通 HTTP 地址',()=>{
 expect(isAgyCliAddress('wsl agy')).toBe(true);
 expect(isAgyCliAddress('wsl -d Ubuntu-24.04 agy')).toBe(true);
 expect(isAgyCliAddress('wsl.exe agy')).toBe(true);
 expect(isAgyCliAddress('agy')).toBe(true);
 expect(isAgyCliAddress('/home/user/.local/bin/agy')).toBe(true);
 expect(isAgyCliAddress('cli://wsl agy')).toBe(true);
 expect(isAgyCliAddress('https://api.openai.com/v1')).toBe(false);
 expect(isAgyCliAddress('wsl ls')).toBe(false);
 expect(providerFor('answer','wsl agy')).toBe('agy');
 expect(providerFor('answer','wsl -d Ubuntu-24.04 agy')).toBe('agy');
 expect(providerFor('jev','wsl agy')).toBe('custom');
 expect(sameProviderOrigin('wsl agy','agy')).toBe(true);
});

it('选择 agy CLI 后默认填入 wsl agy，隐藏密钥输入框并允许免密钥测试与保存',async()=>{
 const onSave=await setup();
 await chooseAnswer('agy');
 expect(answerAddress().value).toBe('wsl agy');
 expect(answerCard().querySelector('textarea')!.value).toBe('auto');
 expect(answerCard().querySelector('input[type=password]')).toBeNull();

 api.mockResolvedValue('连接成功');
 answerCard().querySelector<HTMLButtonElement>('.settings-model-test')!.click();
 await vi.waitFor(()=>expect(api).toHaveBeenCalledWith('test_model',expect.objectContaining({
  kind:'answer',
  key:'',
  config:expect.objectContaining({url:'wsl agy',model:'auto'})
 })));

 await input(answerAddress(),'wsl -d Ubuntu-24.04 agy');
 document.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
 await tick();
 expect(onSave).toHaveBeenCalledTimes(1);
 expect(onSave.mock.calls[0][0].answer.url).toBe('wsl -d Ubuntu-24.04 agy');
 expect(onSave.mock.calls[0][1]).toBe('');
});

it('已有 wsl agy 配置重新打开设置时保持 agy CLI 选中态',async()=>{
 const saved:Settings=structuredClone(baseSettings);
 saved.answer={url:'wsl agy',model:'auto',models:['auto'],has_key:false};
 await setup(saved);
 expect(answerTrigger().textContent).toContain('agy CLI');
 expect(answerAddress().value).toBe('wsl agy');
 expect(answerCard().querySelector('input[type=password]')).toBeNull();
});
