<script lang="ts">
 import {Button} from 'bits-ui';
 import {t} from '../lib/i18n';
 import {icon} from '../lib/icons';
 import {requestId} from '../lib/web-connection';
 import type {MistakeRule} from '../lib/types';
 import Modal from './ui/Modal.svelte';
 import Input from './ui/Input.svelte';
 import Textarea from './ui/Textarea.svelte';

 let {
  rules = [],
  onSave,
  onNotify,
 }: {
  rules?: MistakeRule[];
  onSave: (next: MistakeRule[]) => Promise<void> | void;
  onNotify?: (message: string, undo?: (() => Promise<void>) | null) => void;
 } = $props();

 let search =$state('');
 let busy = $state(false);
 let editing =$state<{id: string | null; wrong: string; correction: string; tag: string; enabled: boolean} | null>(null);
 let formError = $state('');

 const sortedRules =$derived([...rules].sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)));
 const enabledCount = $derived(rules.filter(rule => rule.enabled && rule.correction.trim().length > 0).length);
 const filteredRules =$derived.by(() => {
  const term = search.trim().toLowerCase();
  if (!term) return sortedRules;
  return sortedRules.filter(rule =>
   rule.correction.toLowerCase().includes(term) ||
   rule.wrong.toLowerCase().includes(term) ||
   rule.tag.toLowerCase().includes(term)
  );
 });

 function openCreate() {
  formError = '';
  editing = {id: null, wrong: '', correction: '', tag: '', enabled: true};
 }

 function openEdit(rule: MistakeRule) {
  formError = '';
  editing = {
   id: rule.id,
   wrong: rule.wrong,
   correction: rule.correction,
   tag: rule.tag,
   enabled: rule.enabled,
  };
 }

 async function commit(next: MistakeRule[], successMessage?: string, undoPrevious?: MistakeRule[]) {
  busy = true;
  try {
   await onSave(next);
   if (successMessage && onNotify) {
    onNotify(successMessage, undoPrevious ? async () => { await onSave(undoPrevious); } : undefined);
   }
   return true;
  } catch (e) {
   const msg = $t(String(e));
   if (editing) formError = msg;
   else onNotify?.(msg);
   return false;
  } finally {
   busy = false;
  }
 }

 async function submitForm() {
  if (!editing || busy) return;
  const correction = editing.correction.trim();
  if (!correction) {
   formError =$t('请填写正确结论或必须遵守的规则');
   return;
  }
  formError = '';
  const now = Date.now();
  const wrong = editing.wrong.trim();
  const tag = editing.tag.trim();
  let next: MistakeRule[];
  if (editing.id) {
   next = rules.map(rule => rule.id === editing!.id
    ? {...rule, wrong, correction, tag, enabled: editing!.enabled, updated_at: now}
    : rule
   );
  } else {
   const created: MistakeRule = {
    id: requestId(),
    wrong,
    correction,
    tag,
    enabled: true,
    created_at: now,
    updated_at: now,
   };
   next = [created, ...rules];
  }
  const ok = await commit(next, $t('已保存到错题本，全局生效'));
  if (ok) editing = null;
 }

 async function toggleRule(rule: MistakeRule) {
  if (busy) return;
  const next = rules.map(item => item.id === rule.id
   ? {...item, enabled: !item.enabled, updated_at: Date.now()}
   : item
  );
  await commit(next);
 }

 async function removeRule(rule: MistakeRule) {
  if (busy) return;
  const previous = [...rules];
  const next = rules.filter(item => item.id !== rule.id);
  await commit(next, $t('已删除错题记录'), previous);
 }
</script>

<section class="mistake-book" aria-label={$t('错题本')}>
 <header class="mistake-book-head">
  <div class="mistake-book-title">
   <h1>{$t('错题本')}</h1>
   <span class="mistake-book-count">{$t('全局生效 {value0} / {value1} 条', {value0: enabledCount, value1: rules.length})}</span>
  </div>
  <div class="mistake-book-tools">
   <label class="mistake-book-search">
    <span class="mistake-book-search-icon" aria-hidden="true">{@html icon('search')}</span>
    <Input type="search" aria-label={$t('搜索错题本')} placeholder={$t('搜索错题、规则或标签…')} bind:value={search} />
   </label>
   <Button.Root type="button" class="primary mistake-book-add" disabled={busy} onclick={openCreate}>
    {@html icon('plus')}
    <span>{$t('新增错题')}</span>
   </Button.Root>
  </div>
 </header>

 {#if !rules.length}
  <div class="mistake-book-empty">
   <span class="mistake-book-empty-icon" aria-hidden="true">{@html icon('alert')}</span>
   <h2>{$t('还没有错题记录')}</h2>
   <p>{$t('你可以直接新增长期纠错规则，或在问答中划词点击「纠错」一键收录。所有已启用的错题会自动全局生效，跨案件与所有模型通用。')}</p>
   <Button.Root type="button" class="primary" onclick={openCreate}>
    {@html icon('plus')}
    <span>{$t('新增错题')}</span>
   </Button.Root>
  </div>
 {:else if !filteredRules.length}
  <div class="mistake-book-empty">
   <span class="mistake-book-empty-icon" aria-hidden="true">{@html icon('search')}</span>
   <h2>{$t('没有匹配的错题记录')}</h2>
   <p>{$t('试试其他关键词，或清空搜索条件查看全部规则。')}</p>
  </div>
 {:else}
  <div class="mistake-book-list">
   {#each filteredRules as rule (rule.id)}
    <article class="mistake-card" class:disabled={!rule.enabled}>
     <div class="mistake-card-main">
      <div class="mistake-card-correction">{rule.correction}</div>
      {#if rule.wrong.trim()}
       <blockquote class="mistake-card-wrong">
        <span class="mistake-card-wrong-label">{$t('原错误表述')}</span>
        <span>{rule.wrong}</span>
       </blockquote>
      {/if}
      <div class="mistake-card-meta">
       {#if rule.tag.trim()}
        <span class="mistake-tag">{rule.tag}</span>
       {/if}
       <span class="mistake-state">{rule.enabled ? $t('全局生效中') : $t('已停用')}</span>
      </div>
     </div>
     <div class="mistake-card-actions">
      <Button.Root
       type="button"
       role="switch"
       aria-checked={rule.enabled}
       aria-label={rule.enabled ? $t('停用此错题规则') : $t('启用此错题规则')}
       title={rule.enabled ? $t('停用') : $t('启用')}
       class={`mistake-switch ${rule.enabled ? 'on' : ''}`}
       disabled={busy}
       onclick={() => toggleRule(rule)}
      >
       <span class="mistake-switch-thumb" aria-hidden="true"></span>
      </Button.Root>
      <Button.Root type="button" class="icon-button" title={$t('编辑错题')} aria-label={$t('编辑错题')} disabled={busy} onclick={() => openEdit(rule)}>
       {@html icon('edit')}
      </Button.Root>
      <Button.Root type="button" class="icon-button" title={$t('删除错题')} aria-label={$t('删除错题')} disabled={busy} onclick={() => removeRule(rule)}>
       {@html icon('delete')}
      </Button.Root>
     </div>
    </article>
   {/each}
  </div>
 {/if}
</section>

{#if editing}
 <Modal label={editing.id ? $t('编辑错题') : $t('新增错题')} class="mistake-dialog" onClose={() => { if (!busy) editing = null; }}>
  <form onsubmit={(event) => { event.preventDefault(); void submitForm(); }}>
   <div class="dialog-head">
    <h2>{editing.id ? $t('编辑错题') : $t('新增错题')}</h2>
    <Button.Root type="button" class="icon-button" aria-label={$t('关闭')} disabled={busy} onclick={() => editing = null}>{@html icon('close')}</Button.Root>
   </div>
   <div class="dialog-body mistake-form-body">
    <label class="mistake-field">
     <span>{$t('原错误表述（可选）')}</span>
     <Textarea rows={3} aria-label={$t('原错误表述')} placeholder={$t('模型之前的错误回答或容易混淆的表述…')} bind:value={editing.wrong} />
    </label>
    <label class="mistake-field">
     <span>{$t('正确结论 / 以后必须怎么答')}</span>
     <Textarea rows={4} data-autofocus aria-label={$t('正确结论 / 以后必须怎么答')} placeholder={$t('写明正确事实、计算口径或强制回答规则…')} bind:value={editing.correction} required />
    </label>
    <label class="mistake-field">
     <span>{$t('标签/备注（仅用于整理，不限制生效范围）')}</span>
     <Input aria-label={$t('标签/备注')} placeholder={$t('例如：违约金口径、程序时效、通用')} bind:value={editing.tag} />
    </label>
    {#if formError}<p class="form-error" role="alert">{formError}</p>{/if}
   </div>
   <div class="dialog-footer">
    <Button.Root type="button" disabled={busy} onclick={() => editing = null}>{$t('取消')}</Button.Root>
    <Button.Root type="submit" class="primary" disabled={busy || !editing.correction.trim()}>{$t('保存')}</Button.Root>
   </div>
  </form>
 </Modal>
{/if}
