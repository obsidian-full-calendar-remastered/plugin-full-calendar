import * as React from '../preact-compat-lite';
import { createRoot } from '../preact-compat-client-lite';

describe('preact-compat-lite', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('mounts, updates controlled input via onChange, and unmounts via createRoot', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const changes: string[] = [];

    function ControlledInput() {
      const [val, setVal] = React.useState('init');
      return React.createElement('input', {
        type: 'text',
        className: 'test-input',
        value: val,
        onChange: (e: Event) => {
          const next = (e.target as HTMLInputElement).value;
          changes.push(next);
          setVal(next);
        }
      });
    }

    const root = createRoot(container);
    root.render(React.createElement(ControlledInput, null));

    const input = container.querySelector('input.test-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('init');

    input.value = 'updated';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(changes).toEqual(['updated']);

    root.unmount();
    expect(container.querySelector('input')).toBeNull();
  });

  it('renders and cleans up createPortal targets', () => {
    const host = document.createElement('div');
    const portalTarget = document.createElement('div');
    document.body.append(host, portalTarget);

    const root = createRoot(host);
    root.render(
      React.createElement(
        'div',
        null,
        React.createPortal(
          React.createElement('span', { className: 'portaled' }, 'hi'),
          portalTarget
        )
      )
    );

    expect(portalTarget.querySelector('.portaled')?.textContent).toBe('hi');
    root.unmount();
    expect(portalTarget.querySelector('.portaled')).toBeNull();
  });
});
