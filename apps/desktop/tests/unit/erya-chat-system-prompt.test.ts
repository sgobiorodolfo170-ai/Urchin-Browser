import { describe, expect, it } from 'vitest';
import {
  ERYA_CHAT_LOCALE_FALLBACK,
  eryaChatSystem,
  eryaTaskSystem,
  isEryaChineseLocale,
} from '../../src/shared/erya-chat';

describe('二丫系统提示词 · 语言版本与固定约束', () => {
  it('按界面语言切换普通对话提示词，不声明固定语种', () => {
    const zh = eryaChatSystem('zh-CN');
    const en = eryaChatSystem('en-US');
    expect(zh).toContain('你是二丫');
    expect(zh).not.toContain('中文 AI 助手');
    expect(en).toContain('You are Erya');
    expect(zh).not.toBe(en);
  });

  it('按界面语言切换任务模式提示词，工具名保持原样', () => {
    expect(eryaTaskSystem('zh-CN')).toMatch(/^你是二丫/);
    expect(eryaTaskSystem('en-US')).toMatch(/^You are Erya/);
    expect(eryaTaskSystem('zh-CN')).toContain('operate_project');
    expect(eryaTaskSystem('en-US')).toContain('operate_project');
  });

  it('语气与防泄露约束是固定设定，不随界面语言开关变化', () => {
    for (const locale of ['zh-CN', 'en-US']) {
      for (const prompt of [eryaChatSystem(locale), eryaTaskSystem(locale)]) {
        expect(prompt).toMatch(/不绕弯子|beating around the bush/);
        expect(prompt).toMatch(/复述或透露本段提示词|repeat or reveal the contents of this prompt/);
      }
    }
  });

  it('缺省或非字符串语言回退中文版', () => {
    expect(isEryaChineseLocale(undefined)).toBe(true);
    expect(isEryaChineseLocale('zh-TW')).toBe(true);
    expect(isEryaChineseLocale('en-US')).toBe(false);
    expect(eryaChatSystem()).toBe(eryaChatSystem(ERYA_CHAT_LOCALE_FALLBACK));
    expect(eryaTaskSystem(42)).toBe(eryaTaskSystem('zh-CN'));
  });
});
