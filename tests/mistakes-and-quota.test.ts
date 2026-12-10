// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {mount, tick, unmount} from 'svelte';
import App from '../src/App.svelte';
import MistakeBook from '../src/components/MistakeBook.svelte';
import AgyQuotaBadge from '../src/components/AgyQuotaBadge.svelte';
import {setLanguage} from '../src/lib/i18n';
import type {AgyUsage, Conversation, MistakeRule, Settings} from '../src/lib/types';

const {invoke} = vi.hoisted(() => ({invoke: vi.fn()}));
vi.mock('@tauri-apps/api/core', () => ({invoke, Channel: class { onmessage: ((value: unknown) => void) | undefined; }}));
vi.mock('@tauri-apps/api/event', () => ({listen: vi.fn(async () => () => {})}));
vi.mock('@tauri-apps/api/window', () => ({getCurrentWindow: () => ({onCloseRequested: async () => () => {}})}));
vi.mock('@tauri-apps/plugin-dialog', () => ({open: vi.fn()}));

const sampleUsage: AgyUsage = {
 description: 'Current usage quotas',
 groups: [
  {
   name: 'Gemini Models',
   description: 'Shared across Gemini models',
   buckets: [
    {
     id: 'gemini-5h',
     name: '5-Hour Limit Remaining',
     window: '5h',
     remaining_fraction: 0.8,
     reset_time: '2026-12-08T12:00:00Z',
     description: '5h rolling window',
    },
    {
     id: 'gemini-weekly',
     name: 'Weekly Limit Remaining',
     window: 'weekly',
     remaining_fraction: 0.25727,
     reset_time: '2026-12-13T00:43:24Z',
     description: 'Weekly rolling window',
    },
   ],
  },
  {
   name: 'Claude and GPT models',
   description: 'Shared across Claude and GPT models',
   buckets: [
    {
     id: 'claude-5h',
     name: '5-Hour Limit Remaining',
     window: '5h',
     remaining_fraction: 0.15,
     reset_time: '2026-12-08T12:00:00Z',
     description: '5h rolling window',
    },
   ],
  },
 ],
};

const baseSettings: Settings = {
 answer: {url: 'wsl agy', model: 'gemini-2.5-pro', models: ['auto', 'gemini-2.5-pro'], has_key: false},
 jev: {url: 'https://api.zleap.com/v1', model: 'Zev-1', models: [], has_key: false},
 retrieval: {candidate_k: 50, seed_k: 10, expansion_term_limit: 20, max_hops: 1, top_k: 10, chunk_chars: 2200},
 theme: 'light',
 start_page: 'ask',
 editor_size: 15,
 show_hidden: true,
 watch: true,
 excluded: ['.git'],
 timeout_secs: 120,
 answer_context_tokens: 65536,
 answer_output_tokens: 2048,
 mistake_rules: [],
};

const sampleConversation: Conversation = {
 id: 'conv-1',
 title: '违约金计算问题',
 updated: Date.now(),
 deleted: false,
 messages: [
  {
   question: '违约金按什么标准计算？',
   answer: '根据合同条款，违约金按日万分之五计算。',
   evidence: [],
   model: 'gemini-2.5-pro',
   scope: ['/case-a'],
   references: [],
   status: 'complete',
   error: null,
   retrieval_question: '违约金按什么标准计算？',
  },
 ],
};

const mounted: ReturnType<typeof mount>[] = [];

function mockSelection(node: Node, text: string) {
 const range = {
  getBoundingClientRect: () => ({top: 220, left: 160, width: 120, height: 20, right: 280, bottom: 240}),
 };
 const selection = {
  isCollapsed: false,
  rangeCount: 1,
  anchorNode: node,
  focusNode: node,
  toString: () => text,
  getRangeAt: () => range,
  removeAllRanges: vi.fn(),
 };
 vi.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection);
 return selection;
}

function dispatchNativeClick(button: HTMLButtonElement) {
 button.dispatchEvent(new Event('pointerdown', {bubbles: true, cancelable: true}));
 button.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true}));
 button.dispatchEvent(new Event('pointerup', {bubbles: true, cancelable: true}));
 button.dispatchEvent(new MouseEvent('mouseup', {bubbles: true, cancelable: true}));
 button.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
}

beforeEach(() => {
 setLanguage('zh-CN');
 localStorage.clear();
 localStorage.setItem('sag.onboarding.seen', '1');
 invoke.mockReset();
});

afterEach(async () => {
 for (const app of mounted.splice(0)) await unmount(app);
 vi.restoreAllMocks();
 document.body.innerHTML = '';
 localStorage.clear();
});

it('划词弹出引用和纠错 2 个按钮，点击引用后发送问题带 > 引用块，点击纠错保存到全局错题本', async () => {
 let currentSettings: Settings = structuredClone(baseSettings);
 const runQueries: Array<{question: string}> = [];

 invoke.mockImplementation(async (command, args) => {
  if (command === 'get_settings') return structuredClone(currentSettings);
  if (command === 'save_settings') {
   currentSettings = structuredClone(args.settings);
   return undefined;
  }
  if (command === 'agy_usage') return sampleUsage;
  if (command === 'list_conversations') return [structuredClone(sampleConversation)];
  if (command === 'list_roots') return [{path: '/case-a', name: 'case-a', status: 'ready', count: 1, error: null}];
  if (command === 'list_files') return [];
  if (command === 'list_drafts') return [];
  if (command === 'get_index_status') return {paused: false, tasks: []};
  if (command === 'check_app_update') return {current_version: '0.4.13', latest_version: '0.4.13', available: false, notes: '', download_url: null};
  if (command === 'run_query') {
   runQueries.push({question: args.query.question});
   return {
    terms: [],
    results: [],
    trace: [],
    conversation: {
     ...sampleConversation,
     messages: [
      ...sampleConversation.messages,
      {
       question: args.query.question,
       answer: '收到引用并已核对。',
       evidence: [],
       model: 'gemini-2.5-pro',
       scope: [],
       references: [],
       status: 'complete',
       error: null,
       retrieval_question: args.query.question,
      },
     ],
    },
   };
  }
  return [];
 });

 mounted.push(mount(App, {target: document.body}));
 await vi.waitFor(() => expect(document.querySelector('.conversation-item')).not.toBeNull());

 // 打开已有对话
 document.querySelector<HTMLButtonElement>('.conversation-item')!.click();
 await vi.waitFor(() => expect(document.querySelector('.chat-log .answer-text')).not.toBeNull());

 const answerEl = document.querySelector<HTMLElement>('.chat-log .answer-text')!;
 const textNode = answerEl.firstChild ?? answerEl;
 const selectionFrames: FrameRequestCallback[] = [];
 vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
  selectionFrames.push(callback);
  return selectionFrames.length;
 });
 const selection = mockSelection(textNode, '违约金按日万分之五计算');
 document.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
 await tick();

 const popoverButtons = [...document.querySelectorAll<HTMLButtonElement>('.selection-popover .selection-action')];
 expect(popoverButtons.map(btn => btn.textContent?.trim())).toEqual(['引用', '纠错']);

 // 1) 点击「引用」后出现引用预览条，发送时自动拼入 > 前缀
 dispatchNativeClick(popoverButtons[0]);
 expect(selection.removeAllRanges).toHaveBeenCalledTimes(1);
 selectionFrames.forEach(callback => callback(0));
 await tick();
 expect(document.querySelector('.selection-popover')).toBeNull();
 expect(document.querySelector('.quote-preview-text')?.textContent).toContain('违约金按日万分之五计算');

 const textarea = document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
 textarea.value = '请按合同补充协议重新核对';
 textarea.dispatchEvent(new Event('input', {bubbles: true}));
 await tick();

 document.querySelector<HTMLFormElement>('.composer')!.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
 await vi.waitFor(() => expect(runQueries.length).toBe(1));
 expect(runQueries[0].question).toBe('> 违约金按日万分之五计算\n\n请按合同补充协议重新核对');
 expect(document.querySelector('.quote-preview')).toBeNull();

 // 2) 再次划词后即使触发 selectionchange 且选区折叠，浮条仍保持显示并用已缓存文本完成纠错
 const sel = mockSelection(textNode, '违约金按日万分之五计算');
 document.dispatchEvent(new Event('pointerup', {bubbles: true}));
 await tick();
 sel.isCollapsed = true;
 sel.toString = () => '';
 document.dispatchEvent(new Event('selectionchange'));
 await tick();
 const popoverEl = document.querySelector<HTMLElement>('.selection-popover')!;
 expect(popoverEl).not.toBeNull();
 const containerDown = new Event('pointerdown', {bubbles: true, cancelable: true});
 popoverEl.dispatchEvent(containerDown);
 expect(containerDown.defaultPrevented).toBe(true);
 expect(document.querySelector('.selection-popover')).not.toBeNull();
 const correctBtn = [...document.querySelectorAll<HTMLButtonElement>('.selection-popover .selection-action')][1];
 dispatchNativeClick(correctBtn);
 expect(sel.removeAllRanges).toHaveBeenCalledTimes(1);
 selectionFrames.forEach(callback => callback(0));
 await tick();
 expect(document.querySelector('.selection-popover')).toBeNull();

 const modal = document.querySelector<HTMLElement>('.mistake-dialog');
 expect(modal).not.toBeNull();
 const [wrongInput, correctionInput] = [...modal!.querySelectorAll<HTMLTextAreaElement>('textarea')];
 expect(wrongInput.value).toBe('违约金按日万分之五计算');
 correctionInput.value = '违约金按日万分之三计算（全局适用）';
 correctionInput.dispatchEvent(new Event('input', {bubbles: true}));
 await tick();

 modal!.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
 await vi.waitFor(() => expect(currentSettings.mistake_rules?.length).toBe(1));
 expect(currentSettings.mistake_rules![0]).toMatchObject({
  wrong: '违约金按日万分之五计算',
  correction: '违约金按日万分之三计算（全局适用）',
  enabled: true,
 });
 expect('scope' in currentSettings.mistake_rules![0]).toBe(false);

 // 3) 等纠错弹窗关闭后再次划词，验证点击浮条外部 mousedown 才关闭浮条，且再次划选并点击引用仍可替换引用条
 await vi.waitFor(() => expect(document.querySelector('.mistake-dialog')).toBeNull());
 mockSelection(textNode, '违约金按日万分之五计算');
 document.dispatchEvent(new Event('pointerup', {bubbles: true}));
 await tick();
 expect(document.querySelector('.selection-popover')).not.toBeNull();
 document.body.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true}));
 await tick();
 expect(document.querySelector('.selection-popover')).toBeNull();

 mockSelection(textNode, '二次划选测试条款');
 document.dispatchEvent(new Event('pointerup', {bubbles: true}));
 await tick();
 const secondButtons = [...document.querySelectorAll<HTMLButtonElement>('.selection-popover .selection-action')];
 expect(secondButtons.length).toBe(2);
 dispatchNativeClick(secondButtons[0]);
 await tick();
 expect(document.querySelector('.quote-preview-text')?.textContent).toContain('二次划选测试条款');
 expect(document.querySelector('.selection-popover')).toBeNull();
});

it('MistakeBook 支持新增、搜索过滤、启用停用开关与删除', async () => {
 let rules: MistakeRule[] = [
  {
   id: 'r1',
   wrong: '按日万分之五',
   correction: '违约金按日万分之三计算',
   tag: '违约金',
   enabled: true,
   created_at: 100,
   updated_at: 100,
  },
 ];
 const onSave = vi.fn(async (next: MistakeRule[]) => {
  rules = next;
 });
 const onNotify = vi.fn();

 const comp = mount(MistakeBook, {
  target: document.body,
  props: {rules, onSave, onNotify},
 });
 mounted.push(comp);
 await tick();

 expect(document.querySelector('.mistake-book-count')?.textContent).toContain('1 / 1');

 // 搜索过滤
 const searchInput = document.querySelector<HTMLInputElement>('.mistake-book-search input')!;
 searchInput.value = '不存在的词条';
 searchInput.dispatchEvent(new Event('input', {bubbles: true}));
 await tick();
 expect(document.querySelectorAll('.mistake-card').length).toBe(0);

 searchInput.value = '';
 searchInput.dispatchEvent(new Event('input', {bubbles: true}));
 await tick();
 expect(document.querySelectorAll('.mistake-card').length).toBe(1);

 // 停用开关
 document.querySelector<HTMLButtonElement>('.mistake-switch')!.click();
 await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
 expect(rules[0].enabled).toBe(false);
 const deleteBtn = document.querySelector<HTMLButtonElement>('button[aria-label="删除错题"]')!;
 await vi.waitFor(() => expect(deleteBtn.disabled).toBe(false));

 // 删除规则
 deleteBtn.click();
 await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
 expect(rules.length).toBe(0);
 await vi.waitFor(() => expect(onNotify).toHaveBeenCalledWith('已删除错题记录', expect.any(Function)));
});

it('AgyQuotaBadge 在 agy 模式下展示 5h/周剩余百分比并可展开分组详情，非 agy 模式隐藏', async () => {
 invoke.mockImplementation(async (command) => {
  if (command === 'agy_usage') return sampleUsage;
  return null;
 });

 // 非 agy 模式不渲染且不请求
 const hiddenComp = mount(AgyQuotaBadge, {
  target: document.body,
  props: {config: {url: 'https://api.openai.com/v1', model: 'gpt-4o', models: ['gpt-4o'], has_key: true}},
 });
 mounted.push(hiddenComp);
 await tick();
 expect(document.querySelector('.agy-quota-badge')).toBeNull();
 expect(invoke).not.toHaveBeenCalled();
 await unmount(mounted.pop()!);

 // agy 模式渲染 5h 与周百分比，点击展开所有分组
 const agyComp = mount(AgyQuotaBadge, {
  target: document.body,
  props: {config: {url: 'wsl agy', model: 'gemini-2.5-pro', models: ['gemini-2.5-pro'], has_key: false}},
 });
 mounted.push(agyComp);
 await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('agy_usage', expect.anything()));
 await tick();

 const badge = document.querySelector<HTMLButtonElement>('.agy-quota-badge')!;
 expect(badge).not.toBeNull();
 expect(badge.textContent).toContain('5h 80%');
 expect(badge.textContent).toContain('周 26%');

 badge.click();
 await vi.waitFor(() => expect(document.querySelector('.agy-quota-popover')).not.toBeNull());
 const popoverText = document.querySelector('.agy-quota-popover')!.textContent ?? '';
 expect(popoverText).toContain('Gemini Models');
 expect(popoverText).toContain('Claude and GPT models');
 expect(popoverText).toContain('重置时间：');
});
