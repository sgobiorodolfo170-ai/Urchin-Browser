import { describe, expect, it } from 'vitest';
import { classifyBrowserShortcut } from '../../src/shared/browser-shortcuts';

const ctrl = { type: 'keyDown', control: true };

describe('browser shortcut classification', () => {
  it('classifies tab shortcuts and numeric tab selection', () => {
    expect(classifyBrowserShortcut({ ...ctrl, key: 't' })).toEqual({ type: 'new-tab' });
    expect(classifyBrowserShortcut({ ...ctrl, key: 'w' })).toEqual({ type: 'close-tab' });
    expect(classifyBrowserShortcut({ ...ctrl, key: 'Tab' })).toEqual({ type: 'next-tab' });
    expect(classifyBrowserShortcut({ ...ctrl, key: 'Tab', shift: true })).toEqual({
      type: 'previous-tab',
    });
    expect(classifyBrowserShortcut({ ...ctrl, key: '3' })).toEqual({
      type: 'select-tab',
      index: 2,
    });
  });

  it('classifies find and workspace shortcuts', () => {
    expect(classifyBrowserShortcut({ ...ctrl, key: 'f' })).toBe('find');
    expect(classifyBrowserShortcut({ ...ctrl, key: 'ArrowRight', alt: true })).toEqual({
      type: 'next-workspace',
    });
    expect(classifyBrowserShortcut({ ...ctrl, key: 'ArrowLeft', alt: true })).toEqual({
      type: 'previous-workspace',
    });
    expect(classifyBrowserShortcut({ ...ctrl, key: '2', alt: true })).toEqual({
      type: 'select-workspace',
      index: 1,
    });
  });

  it('ignores key-up, auto-repeat, plain keys and unsupported combinations', () => {
    expect(classifyBrowserShortcut({ ...ctrl, key: 't', type: 'keyUp' })).toBeNull();
    expect(classifyBrowserShortcut({ ...ctrl, key: 't', isAutoRepeat: true })).toBeNull();
    expect(classifyBrowserShortcut({ type: 'keyDown', key: 't' })).toBeNull();
    expect(classifyBrowserShortcut({ ...ctrl, key: 't', alt: true })).toBeNull();
    expect(classifyBrowserShortcut({ ...ctrl, key: 'f', shift: true })).toBeNull();
  });
});
