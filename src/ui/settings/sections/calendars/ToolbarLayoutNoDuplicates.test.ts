const menuTitles: string[] = [];

interface MockMenuItem {
  setTitle: (s: string) => MockMenuItem;
  onClick: (fn: () => void) => MockMenuItem;
}

interface MockMenu {
  addItem: (cb: (item: MockMenuItem) => void) => MockMenu;
  addSeparator: () => MockMenu;
  showAtMouseEvent: () => void;
}

jest.mock(
  'obsidian',
  () => ({
    Platform: {
      isPhone: false,
      isMobile: false,
      isDesktop: true
    },
    setIcon: jest.fn(),
    Menu: jest.fn().mockImplementation((): MockMenu => {
      menuTitles.length = 0;
      const menuObj: MockMenu = {
        addItem: jest.fn((cb: (item: MockMenuItem) => void): MockMenu => {
          const item: MockMenuItem = {
            setTitle: jest.fn((title: string): MockMenuItem => {
              menuTitles.push(title);
              return item;
            }),
            onClick: jest.fn((): MockMenuItem => item)
          };
          cb(item);
          return menuObj;
        }),
        addSeparator: jest.fn((): MockMenu => menuObj),
        showAtMouseEvent: jest.fn()
      };
      return menuObj;
    })
  }),
  { virtual: true }
);

jest.mock('../../../../features/i18n/i18n', () => ({
  i18n: { language: 'en' },
  t: jest.fn((key: string) => key)
}));

import { buildCustomButtons, getButtonLabelDensity, getToolbarLayout } from './calendarToolbar';

describe('Responsive toolbar layout and deduplicated More menu', () => {
  beforeEach(() => {
    menuTitles.length = 0;
  });

  it('uses 3 adaptive label density tiers for narrow widths', () => {
    expect(getButtonLabelDensity(380)).toBe('xs');
    expect(getButtonLabelDensity(460)).toBe('compact');
    expect(getButtonLabelDensity(640)).toBe('full');
  });

  it('keeps header uncluttered in compact-desktop without duplicate analysis button', () => {
    const customButtons = {
      addEvent: { text: '+ Add', click: jest.fn() },
      analysis: { text: 'Analysis', click: jest.fn() },
      workspace: { text: 'Workspace', click: jest.fn() }
    };

    const layout = getToolbarLayout(720, {
      customButtons,
      showResourceViews: false
    });

    expect(layout.mode).toBe('compact-desktop');
    expect(layout.headerToolbar).toEqual({
      left: 'prev,today,next search',
      center: 'title',
      right: 'addEvent more'
    });
    expect(layout.footerToolbar).toEqual({
      left: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek',
      right: 'workspace'
    });
  });

  it('switches to two-chunk header under 600px so centered titles do not clip', () => {
    const customButtons = {
      addEvent: { text: '+ Add', click: jest.fn() },
      analysis: { text: 'Analysis', click: jest.fn() },
      workspace: { text: 'Workspace', click: jest.fn() }
    };

    const layout = getToolbarLayout(520, {
      customButtons,
      showResourceViews: false
    });

    expect(layout.mode).toBe('narrow');
    expect(layout.headerToolbar).toEqual({
      left: 'title',
      center: '',
      right: 'addEvent search more'
    });
    expect(layout.footerToolbar).toEqual({
      left: 'prev,today,next',
      right: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek'
    });
  });

  it('omits footer-visible controls from the More menu to avoid duplicate actions', () => {
    const customButtons = {
      analysis: { text: 'Analysis', click: jest.fn() },
      workspace: { text: 'Workspace', click: jest.fn() }
    };
    const containerEl = document.createElement('div');
    let currentMode: 'compact-desktop' | 'narrow' = 'compact-desktop';

    const built = buildCustomButtons({
      customButtons,
      showResourceViews: false,
      getToolbarMode: () => currentMode,
      hasFooterToolbar: () => true,
      getCalendar: () => null,
      getDateNavigation: () => null,
      containerEl
    });

    built.more.click(new MouseEvent('click'));
    expect(menuTitles).toEqual(['ui.view.buttons.analysis', 'ui.view.toolbar.goToDate']);
    expect(menuTitles).not.toContain('ui.view.workspace.menuLabel');
    expect(menuTitles).not.toContain('settings.viewOptions.month');

    currentMode = 'narrow';
    built.more.click(new MouseEvent('click'));
    expect(menuTitles).toEqual([
      'ui.view.workspace.menuLabel',
      'ui.view.buttons.analysis',
      'ui.view.toolbar.goToDate'
    ]);
  });
});
