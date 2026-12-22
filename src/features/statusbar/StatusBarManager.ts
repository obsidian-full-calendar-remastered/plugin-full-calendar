/**
 * @file StatusBarManager.ts
 * @brief Manages the Full Calendar status bar item.
 *
 * @description
 * This class is responsible for creating, updating, and removing a status bar
 * item that displays the currently active event. It subscribes to the TimeEngine
 * via the EventCache to receive time-state updates and reactively updates the UI.
 *
 * @license See LICENSE.md
 */

import { PluginState } from '../../core/PluginState';
import { t } from '../i18n/i18n';
import { Menu } from 'obsidian';
import { DateTime, Duration } from 'luxon';
import FullCalendarPlugin from '../../main';
import { FullCalendarSettings } from '../../types/settings';
import { TimeState } from '../../core/TimeEngine';
import { openFileForEvent } from '../../utils/eventActions';
import { isHttpLocationUrl, normalizeEventLocation } from '../../utils/eventLocation';
import { extractMeetingUrl } from '../../utils/meetingUrl';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { setCssProps } from '../../utils/domUtils';

// Helper for relative time display
function formatRelativeTime(duration: Duration, prefix: 'starts' | 'ends'): string {
  const minutes = Math.floor(duration.as('minutes'));
  const hours = Math.floor(duration.as('hours'));

  if (minutes < 1) return `${prefix} now`;
  if (minutes < 60) return `${prefix} in ${minutes}m`;
  if (hours < 24) {
    const remainingMinutes = minutes % 60;
    return remainingMinutes === 0
      ? `${prefix} in ${hours}h`
      : `${prefix} in ${hours}h ${remainingMinutes}m`;
  }
  return `${prefix} in ${Math.floor(duration.as('days'))}d`;
}

export class StatusBarManager {
  private plugin: FullCalendarPlugin;
  private statusBarItemEl: HTMLElement | null = null;
  private timeTickCallback: ((state: TimeState) => void) | null = null;
  private currentState: TimeState | null = null;

  constructor(plugin: FullCalendarPlugin) {
    this.plugin = plugin;
  }

  public unload(): void {
    // Unsubscribe and remove the status bar item
    if (this.timeTickCallback) {
      PluginState.getCache().off('time-tick', this.timeTickCallback);
      this.timeTickCallback = null;
    }
    if (this.statusBarItemEl) {
      this.statusBarItemEl.remove();
      this.statusBarItemEl = null;
    }
  }

  public update(settings: FullCalendarSettings): void {
    const shouldBeRunning = settings.showEventInStatusBar; // Assumes this setting will be created.
    const isRunning = this.timeTickCallback !== null;

    if (shouldBeRunning && !isRunning) {
      if (!this.statusBarItemEl) {
        this.statusBarItemEl = this.plugin.addStatusBarItem();
        this.statusBarItemEl.onClickEvent(ev => this.handleClick(ev));
      }
      this.timeTickCallback = (state: TimeState) => this.handleTimeTick(state);
      const cache = PluginState.getCache();
      cache.on('time-tick', this.timeTickCallback);
      const lastState = cache.getLastTimeState?.();
      if (lastState) {
        this.handleTimeTick(lastState);
      }
    } else if (!shouldBeRunning && isRunning) {
      if (this.timeTickCallback) {
        PluginState.getCache().off('time-tick', this.timeTickCallback);
        this.timeTickCallback = null;
      }
      if (this.statusBarItemEl) {
        this.statusBarItemEl.remove();
        this.statusBarItemEl = null;
      }
    }
  }

  // REPLACED handleTimeTick with enhanced relative-time version
  private handleTimeTick(state: TimeState): void {
    this.currentState = state;
    if (!this.statusBarItemEl) return;

    const now = DateTime.now();
    let newText = '';

    const currentEvent = state.current;
    const nextEvent = state.upcoming[0];

    if (currentEvent) {
      const endsIn = currentEvent.end.diff(now);
      const relativeTime = formatRelativeTime(endsIn, 'ends');
      const title = currentEvent.event.title;
      const truncatedTitle = title.length > 25 ? `${title.substring(0, 25)}...` : title;
      newText = `Event: ${truncatedTitle} (${relativeTime})`;
    } else if (nextEvent) {
      const startsIn = nextEvent.start.diff(now);
      const relativeTime = formatRelativeTime(startsIn, 'starts');
      const title = nextEvent.event.title;
      const truncatedTitle = title.length > 25 ? `${title.substring(0, 25)}...` : title;
      newText = `Next: ${truncatedTitle} (${relativeTime})`;
    }

    if (this.statusBarItemEl.textContent !== newText) {
      this.statusBarItemEl.setText(newText);
    }

    setCssProps(this.statusBarItemEl, { display: newText ? 'block' : 'none' });
  }

  private handleClick(ev: MouseEvent): void {
    if (!this.currentState) return;
    const menu = new Menu();
    let hasTopActions = false;

    if (this.currentState.current) {
      hasTopActions = true;
      menu.addItem(item => {
        item
          .setTitle(
            t('ui.statusBar.goToNote', { title: this.currentState?.current?.event.title ?? '' })
          )
          .setIcon('file-text')
          .onClick(() => {
            if (this.currentState?.current) {
              void openFileForEvent(
                PluginState.getCache(),
                this.plugin.app,
                this.currentState.current.id
              );
            }
          });
      });
    }

    const activeOrNext = this.currentState.current ?? this.currentState.upcoming[0];
    if (activeOrNext) {
      const locationUrl = normalizeEventLocation(activeOrNext.event.location);
      const hasLocationUrl = Boolean(locationUrl && isHttpLocationUrl(locationUrl));
      const meetingUrl = extractMeetingUrl(activeOrNext.event);
      const isCurrent = Boolean(this.currentState.current);

      if (hasLocationUrl && locationUrl && locationUrl !== meetingUrl) {
        hasTopActions = true;
        menu.addItem(item => {
          item
            .setTitle(t('ui.view.contextMenu.openLocationUrl'))
            .setIcon('external-link')
            .onClick(() => {
              openExternalUrl(locationUrl);
            });
        });
      }
      if (meetingUrl) {
        hasTopActions = true;
        const joinLabel = isCurrent
          ? t('ui.view.contextMenu.joinMeeting')
          : `${t('ui.view.contextMenu.joinMeeting')} (${activeOrNext.event.title})`;
        menu.addItem(item => {
          item
            .setTitle(joinLabel)
            .setIcon('video')
            .onClick(() => {
              openExternalUrl(meetingUrl);
            });
        });
      }
    }

    if (this.currentState.upcoming.length > 0) {
      if (hasTopActions) {
        menu.addSeparator();
      }
      menu.addItem(item => item.setTitle(t('ui.statusBar.upcomingEvents')).setDisabled(true));

      this.currentState.upcoming.slice(0, 5).forEach(eventData => {
        // Show next 5
        menu.addItem(item => {
          const time = eventData.start.toFormat('h:mm a');
          item.setTitle(`${time}: ${eventData.event.title}`).onClick(() => {
            void openFileForEvent(PluginState.getCache(), this.plugin.app, eventData.id);
          });
        });
      });
    } else if (!this.currentState.current) {
      menu.addItem(item => item.setTitle(t('ui.statusBar.noUpcomingEvents')).setDisabled(true));
    }

    menu.showAtMouseEvent(ev);
  }
}
