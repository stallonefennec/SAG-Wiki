import {expect,it} from 'vitest';
import {reasoningLevels} from '../src/lib/reasoning';

it('agy 同族模型只显示实际可用的后缀档位，并按档位排序',()=>{
 expect(reasoningLevels('gemini-4-neon-high','wsl agy',[
  'auto','gemini-4-neon-high','gemini-4-neon-low','gemini-4-hydrogen-medium','gemini-4-neon-medium',
 ])).toEqual([
  {value:'low',label:'低',model:'gemini-4-neon-low'},
  {value:'medium',label:'中',model:'gemini-4-neon-medium'},
  {value:'high',label:'高',model:'gemini-4-neon-high'},
 ]);
});

it('agy 将 minimal 映射到低档，且缺失的同族刻度不会生成',()=>{
 expect(reasoningLevels('gemini-4-hydrogen-low','wsl agy',['gemini-4-hydrogen-minimal','gemini-4-hydrogen-low','gemini-4-hydrogen-high'])).toEqual([
  {value:'low',label:'低',model:'gemini-4-hydrogen-minimal'},
  {value:'high',label:'高',model:'gemini-4-hydrogen-high'},
 ]);
});

it('agy 的未标档模型明确保持默认档位',()=>{
 expect(reasoningLevels('gemini-4-hydrogen','wsl agy')).toEqual([{value:null,label:'默认'}]);
});
