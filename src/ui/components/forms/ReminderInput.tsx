/**
 * @file ReminderInput.tsx
 * @brief Custom-inputtable numeric reminder combobox with click/focus preset dropdown.
 *
 * @description
 * Allows typing any non-negative integer minute offset while surfacing common
 * reminder presets in an anchored dropdown on click, focus, or keyboard navigation.
 * Automatically flips upward when near the bottom of the modal/viewport so
 * options are never clipped on desktop or mobile screens.
 *
 * @license See LICENSE.md
 */

import * as React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

export interface ReminderSuggestion {
  readonly value: number;
  readonly label: string;
}

export interface ReminderInputProps {
  readonly value: number | string;
  readonly onChange: (newValue: string) => void;
  readonly suggestions: readonly ReminderSuggestion[];
  readonly placeholder?: string;
  readonly unitLabel?: string;
  readonly clearAriaLabel?: string;
  readonly ariaLabel?: string;
  readonly title?: string;
  readonly max?: number;
  readonly maxExceededMessage?: string;
  readonly disabled?: boolean;
}

/**
 * Normalizes user text to non-negative integer digits (or empty string).
 * Strips non-digit characters and redundant leading zeros (`"00"` -> `"0"`, `"015"` -> `"15"`).
 */
export function sanitizeReminderDigits(raw: string): string {
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) {
    return '';
  }
  return digits.replace(/^0+(?=\d)/, '');
}

const DROPDOWN_ESTIMATED_HEIGHT_PX = 220;

export const ReminderInput = ({
  value,
  onChange,
  suggestions,
  placeholder,
  unitLabel = 'min',
  clearAriaLabel,
  ariaLabel,
  title,
  max,
  maxExceededMessage,
  disabled = false
}: ReminderInputProps) => {
  const listboxId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const [isOpen, setIsOpen] = useState(false);
  const [dropUp, setDropUp] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const stringValue = value === '' || value === undefined || value === null ? '' : String(value);

  const visibleSuggestions = useMemo(
    () => (max !== undefined ? suggestions.filter(item => item.value <= max) : suggestions),
    [suggestions, max]
  );

  // Enforce optional upper bound via native HTML5 constraint validation
  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    if (max !== undefined && stringValue !== '' && Number(stringValue) > max) {
      input.setCustomValidity(maxExceededMessage || `Must be at most ${max}.`);
    } else {
      input.setCustomValidity('');
    }
  }, [stringValue, max, maxExceededMessage]);

  const computeDropDirection = () => {
    const el = wrapperRef.current;
    if (!el) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    const modalContainer = el.closest('.modal-content, .modal');
    const viewHeight = el.ownerDocument?.defaultView?.innerHeight ?? 768;
    const containerRect = modalContainer
      ? modalContainer.getBoundingClientRect()
      : { top: 0, bottom: viewHeight };

    // In headless/jsdom environments where layout rects are all 0, default downward.
    if (rect.top === 0 && rect.bottom === 0 && containerRect.bottom === 0) {
      return false;
    }

    const effectiveBottom =
      containerRect.bottom > 0 ? Math.min(containerRect.bottom, viewHeight) : viewHeight;
    const effectiveTop = Math.max(0, containerRect.top);
    const spaceBelow = effectiveBottom - rect.bottom;
    const spaceAbove = rect.top - effectiveTop;

    return spaceBelow < DROPDOWN_ESTIMATED_HEIGHT_PX && spaceAbove > spaceBelow;
  };

  const openDropdown = () => {
    if (disabled || visibleSuggestions.length === 0) {
      return;
    }
    setDropUp(computeDropDirection());
    setIsOpen(true);
  };

  // Close when clicking/tapping outside the combobox (supports multi-window popouts & mobile touch)
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const doc = wrapperRef.current?.ownerDocument;
    if (!doc) {
      return;
    }
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (target && wrapperRef.current && !wrapperRef.current.contains(target)) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    };
    doc.addEventListener('mousedown', handlePointerDown);
    doc.addEventListener('touchstart', handlePointerDown, { passive: true });
    return () => {
      doc.removeEventListener('mousedown', handlePointerDown);
      doc.removeEventListener('touchstart', handlePointerDown);
    };
  }, [isOpen]);

  // Keep keyboard-highlighted option scrolled into view
  useEffect(() => {
    if (!isOpen || activeIndex < 0 || !listRef.current) {
      return;
    }
    const activeEl = listRef.current.children[activeIndex] as HTMLElement | undefined;
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen, activeIndex]);

  const selectSuggestion = (minutes: number) => {
    onChange(String(minutes));
    setIsOpen(false);
    setActiveIndex(-1);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const sanitized = sanitizeReminderDigits(e.target.value);
    onChange(sanitized);
    setActiveIndex(-1);
  };

  const handleClear = () => {
    if (disabled) {
      return;
    }
    onChange('');
    setActiveIndex(-1);
    inputRef.current?.focus();
  };

  const handleWrapperBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    const nextFocused = e.relatedTarget as Node | null;
    if (nextFocused && e.currentTarget.contains(nextFocused)) {
      return;
    }
    setIsOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) {
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        openDropdown();
        const selectedIdx = visibleSuggestions.findIndex(
          s => stringValue !== '' && s.value === Number(stringValue)
        );
        setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
        return;
      }
      if (visibleSuggestions.length > 0) {
        setActiveIndex(prev => (prev + 1) % visibleSuggestions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        openDropdown();
        setActiveIndex(visibleSuggestions.length - 1);
        return;
      }
      if (visibleSuggestions.length > 0) {
        setActiveIndex(prev => (prev <= 0 ? visibleSuggestions.length - 1 : prev - 1));
      }
      return;
    }

    if (
      e.key === 'Enter' &&
      isOpen &&
      activeIndex >= 0 &&
      activeIndex < visibleSuggestions.length
    ) {
      e.preventDefault();
      selectSuggestion(visibleSuggestions[activeIndex].value);
      return;
    }

    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation?.();
      setIsOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div
      ref={wrapperRef}
      className={`ofc-reminder-combobox ${isOpen ? 'is-open' : ''} ${disabled ? 'is-disabled' : ''}`}
      onBlur={handleWrapperBlur}
    >
      <div className="ofc-reminder-input-shell">
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          role="combobox"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-controls={isOpen ? listboxId : undefined}
          aria-label={ariaLabel}
          title={title}
          placeholder={placeholder}
          value={stringValue}
          disabled={disabled}
          onFocus={openDropdown}
          onClick={openDropdown}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          className="ofc-reminder-input"
        />
        <div className="ofc-reminder-suffix">
          {stringValue !== '' && (
            <>
              <span className="ofc-reminder-unit" aria-hidden="true">
                {unitLabel}
              </span>
              {!disabled && (
                <button
                  type="button"
                  className="ofc-reminder-clear-btn"
                  aria-label={clearAriaLabel || 'Clear'}
                  title={clearAriaLabel || 'Clear'}
                  tabIndex={-1}
                  onMouseDown={e => e.preventDefault()}
                  onClick={handleClear}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="12"
                    height="12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className={`ofc-reminder-chevron-btn ${isOpen ? 'is-open' : ''}`}
            tabIndex={-1}
            aria-hidden="true"
            disabled={disabled}
            onMouseDown={e => {
              e.preventDefault();
              if (disabled) {
                return;
              }
              if (isOpen) {
                setIsOpen(false);
                setActiveIndex(-1);
              } else {
                openDropdown();
                inputRef.current?.focus();
              }
            }}
          >
            <svg
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
        </div>
      </div>

      {isOpen && visibleSuggestions.length > 0 && (
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          className={`ofc-reminder-dropdown ${dropUp ? 'is-drop-up' : ''}`}
        >
          {visibleSuggestions.map((item, idx) => {
            const isSelected = stringValue !== '' && Number(stringValue) === item.value;
            const isActive = idx === activeIndex;
            return (
              <button
                key={item.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`ofc-reminder-option ${isSelected ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}`}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectSuggestion(item.value)}
              >
                <span className="ofc-reminder-option-label">{item.label}</span>
                <span className="ofc-reminder-option-meta">
                  {item.value} {unitLabel}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
