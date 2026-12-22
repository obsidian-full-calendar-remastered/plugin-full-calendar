/**
 * @file EventEnhancer.ts
 * @brief Defines the event enhancement pipeline for advanced categorization.
 *
 * @description
 * This class provides a stateless pipeline for transforming OFCEvents. It decouples
 * the core data engine from the "Advanced Categorization" feature by centralizing
 * the logic for parsing categories from titles on the read path and reconstructing
 * titles for storage on the write path.
 *
 * @license See LICENSE.md
 */

import { OFCEvent } from '../types';
import { FullCalendarSettings } from '../types/settings';
import { constructTitle, getCategoryLookup, parseTitle } from '../features/category/categoryParser';
import { canonicalizeEventTiming } from './time/RecurrenceCanonicalizer';
import { isExplicitFloatingTimezone, resolveSourceZone } from './time/TimezoneResolver';

export class EventEnhancer {
  private settings: FullCalendarSettings;

  constructor(settings: FullCalendarSettings) {
    this.settings = settings;
  }

  /**
   * Updates the settings object used by the enhancer.
   * @param newSettings The latest plugin settings.
   */
  public updateSettings(newSettings: FullCalendarSettings): void {
    this.settings = newSettings;
  }

  /**
   * The "read path" transformation (strictly in-memory; never writes to disk).
   * Parses categories from the title if enabled, and runs `TimeEngine.canonicalizeEventTiming`
   * to strip stale `allDay` timezones and hoist inline `DTSTART`/`EXDATE` lines in-memory.
   *
   * @param rawEvent The raw event object from a provider.
   * @returns An enhanced, canonical OFCEvent ready for the cache and UI.
   */
  public enhance(rawEvent: OFCEvent): OFCEvent {
    // 1. Parse categories from the title if the feature is enabled.
    let categorizedEvent = rawEvent;
    if (this.settings.enableAdvancedCategorization) {
      const { names } = getCategoryLookup(this.settings.categorySettings);
      const { category, subCategory, title } = parseTitle(rawEvent.title, names);
      const resolvedSubCategory = subCategory || rawEvent.subCategory;
      const subPrefix = resolvedSubCategory ? `${resolvedSubCategory} - ` : '';
      categorizedEvent = {
        ...rawEvent,
        title: resolvedSubCategory && !title.startsWith(subPrefix) ? `${subPrefix}${title}` : title,
        category: category || rawEvent.category,
        subCategory: resolvedSubCategory
      };
    }

    // 2. Canonicalize timing fields strictly in-memory via TimeEngine pure kernel.
    return canonicalizeEventTiming(categorizedEvent);
  }

  /**
   * The "write path" transformation.
   * Canonicalizes timing via `TimeEngine`, sets/clears `timezone` according to event type,
   * and reconstructs the flat title string for storage.
   *
   * @param structuredEvent An event from the cache/UI being explicitly saved by the user.
   * @returns A new event object ready to be written to a provider.
   */
  public prepareForStorage(structuredEvent: OFCEvent): OFCEvent {
    const canonical = canonicalizeEventTiming(structuredEvent);
    const eventForStorage = { ...canonical };

    // Explicitly set/remove the timezone property to ensure
    // it is correctly serialized into storage.
    if (!eventForStorage.allDay) {
      if (isExplicitFloatingTimezone(eventForStorage.timezone)) {
        eventForStorage.timezone = 'floating';
      } else {
        eventForStorage.timezone = resolveSourceZone(
          eventForStorage.timezone,
          this.settings.displayTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone
        );
      }
    } else {
      // All-day events MUST NOT have a timezone property.
      delete eventForStorage.timezone;
    }

    // 2. Second, construct the full title if categorization is enabled.
    if (!this.settings.enableAdvancedCategorization) {
      return eventForStorage;
    }

    // Create a new object for title construction to avoid mutating the one we just fixed.
    const finalEvent = { ...eventForStorage };
    const subCategoryPrefix = finalEvent.subCategory ? `${finalEvent.subCategory} - ` : '';
    const titleAlreadyIncludesSubCategory =
      !!subCategoryPrefix && finalEvent.title.startsWith(subCategoryPrefix);

    finalEvent.title = titleAlreadyIncludesSubCategory
      ? constructTitle(finalEvent.category, undefined, finalEvent.title)
      : constructTitle(finalEvent.category, finalEvent.subCategory, finalEvent.title);

    // Remove the separate category fields to avoid them being written to storage.
    delete finalEvent.category;
    delete finalEvent.subCategory;

    return finalEvent;
  }
}
