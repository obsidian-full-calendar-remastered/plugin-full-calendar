import { shouldIgnoreKeyEvent } from './guard';

function dispatchSynthetic(target: EventTarget, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true, ...init });
}

describe('shouldIgnoreKeyEvent', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('allows normal keys when nothing editable or overlay is active', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    const evt = dispatchSynthetic(div);
    Object.defineProperty(evt, 'target', { value: div });
    expect(shouldIgnoreKeyEvent(evt, document)).toBe(false);
  });

  it('ignores defaultPrevented and composing events', () => {
    const prevented = dispatchSynthetic(document.body);
    prevented.preventDefault();
    expect(shouldIgnoreKeyEvent(prevented, document)).toBe(true);

    const composing = dispatchSynthetic(document.body, { isComposing: true });
    expect(shouldIgnoreKeyEvent(composing, document)).toBe(true);
  });

  it('ignores lone modifiers', () => {
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']) {
      const evt = dispatchSynthetic(document.body, { key });
      expect(shouldIgnoreKeyEvent(evt, document)).toBe(true);
    }
  });

  it('ignores text inputs, textarea, select, contenteditable, and CodeMirror', () => {
    const textInput = document.createElement('input');
    textInput.type = 'text';
    document.body.appendChild(textInput);
    const evt1 = dispatchSynthetic(textInput);
    Object.defineProperty(evt1, 'target', { value: textInput });
    expect(shouldIgnoreKeyEvent(evt1, document)).toBe(true);

    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    const evt2 = dispatchSynthetic(textarea);
    Object.defineProperty(evt2, 'target', { value: textarea });
    expect(shouldIgnoreKeyEvent(evt2, document)).toBe(true);

    const select = document.createElement('select');
    document.body.appendChild(select);
    const evt3 = dispatchSynthetic(select);
    Object.defineProperty(evt3, 'target', { value: select });
    expect(shouldIgnoreKeyEvent(evt3, document)).toBe(true);

    const ce = document.createElement('div');
    ce.setAttribute('contenteditable', '');
    document.body.appendChild(ce);
    const evt4 = dispatchSynthetic(ce);
    Object.defineProperty(evt4, 'target', { value: ce });
    expect(shouldIgnoreKeyEvent(evt4, document)).toBe(true);

    const cm = document.createElement('div');
    cm.className = 'cm-editor';
    const cmChild = document.createElement('div');
    cm.appendChild(cmChild);
    document.body.appendChild(cm);
    const evt5 = dispatchSynthetic(cmChild);
    Object.defineProperty(evt5, 'target', { value: cmChild });
    expect(shouldIgnoreKeyEvent(evt5, document)).toBe(true);
  });

  it('does NOT ignore checkbox/radio/button inputs', () => {
    for (const type of ['checkbox', 'radio', 'button', 'range']) {
      const input = document.createElement('input');
      input.type = type;
      document.body.appendChild(input);
      const evt = dispatchSynthetic(input);
      Object.defineProperty(evt, 'target', { value: input });
      expect(shouldIgnoreKeyEvent(evt, document)).toBe(false);
      input.remove();
    }
  });

  it('ignores keys when modal, menu, suggestion container, or open DatePicker exists', () => {
    for (const cls of ['modal-container', 'menu', 'suggestion-container']) {
      const overlay = document.createElement('div');
      overlay.className = cls;
      document.body.appendChild(overlay);
      expect(shouldIgnoreKeyEvent(dispatchSynthetic(document.body), document)).toBe(true);
      overlay.remove();
    }

    const picker = document.createElement('div');
    picker.className = 'flatpickr-calendar open';
    document.body.appendChild(picker);
    expect(shouldIgnoreKeyEvent(dispatchSynthetic(document.body), document)).toBe(true);
    picker.remove();
  });
});
