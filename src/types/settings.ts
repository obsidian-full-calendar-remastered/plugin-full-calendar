import { CalendarInfo } from './calendar_settings';
// Import lazily-referenced type for chrono analyser configuration.
// Placed inside a type-only import to avoid pulling heavy modules at runtime here.

import type { InsightsConfig } from '../chrono_analyser/ui/ui';
import type { ViewSpanSettings } from '../ui/calendar/views/ViewRegistry';

export type AllDaySlotMode = 'capped' | 'full' | 'hidden';
export type EnglishDateFormatMode = 'auto' | 'en-US' | 'en-GB';

export interface TriggerRule {
  id: string;
  bucketType: string;
  matchField?: string;
  matchPattern: string;
  useRegex: boolean;
}

export interface ContextProfile {
  id: string;
  name: string;
  activationThresholdMins: number;
  softBreakLimitMins: number;
  primaryEvidenceRules: TriggerRule[];
  supportingEvidenceRules?: TriggerRule[];
  hardBreakRules: TriggerRule[];
  titleTemplate: string;
  color: string;
}

export interface ActivityWatchSettings {
  enabled: boolean;
  apiUrl: string;
  lastSyncTime: number;
  autoSyncEnabled: boolean;
  autoSyncIntervalMins: number;
  targetCalendarId: string;
  syncStrategy: 'auto' | 'custom';
  customDateStart: string;
  customDateEnd: string;
  profiles: ContextProfile[];
}

export type TasksDateTarget = 'scheduledDate' | 'startDate' | 'dueDate';
export type LinkedNoteLinkStrategy = 'name' | 'deadline';

export type TasksBacklogDateTarget = TasksDateTarget;
export type TasksDisplayFormat = 'standard' | 'dayPlanner';

export interface TasksIntegrationSettings {
  backlogDateTarget: TasksBacklogDateTarget;
  calendarDisplayDateTarget: TasksDateTarget;
  openEditModalAfterBacklogDrop: boolean;
  taskDisplayFormat?: TasksDisplayFormat;
  includeGlobalQueryInBacklog?: boolean;
  backlogQuery?: string;
}

export interface MilestonesSettings {
  counters: Record<string, number>;
  unlockedAt: Record<string, number>;
  shown: Record<string, number>;
}

export type ApiScope =
  | 'ui:open-calendar'
  | 'ui:open-sidebar'
  | 'ui:change-view'
  | 'ui:modals'
  | 'events:read'
  | 'events:write'
  | 'providers:read'
  | 'providers:write'
  | 'settings:read'
  | 'settings:write'
  | 'system:full-access';

export interface ApiTokenRecord {
  pluginId: string;
  reason: string;
  requestedScopes: ApiScope[];
  grantedScopes: ApiScope[];
  grantedAt: number;
  lastUsedAt?: number;
}

export interface BusinessHoursSettings {
  enabled: boolean;
  daysOfWeek: number[]; // 0=Sunday, 1=Monday, etc.
  startTime: string; // Format: 'HH:mm'
  endTime: string; // Format: 'HH:mm'
}

export interface TitleFilterSettings {
  mode: 'show-only' | 'hide';
  patterns: string[];
}

export interface WorkspaceSettings extends ViewSpanSettings {
  id: string;
  name: string;

  // View Configuration
  defaultView?: {
    desktop?: string;
    mobile?: string;
  };
  defaultDate?: string; // 'today' | 'thisWeek' | 'thisMonth' | '+1d' | ISO date string

  // Source & Content Filtering
  visibleCalendars?: string[]; // Calendar IDs to show (if empty, show all)
  defaultCalendarId?: string; // Override the calendar pre-selected when creating an event
  categoryFilter?: {
    mode: 'show-only' | 'hide'; // Filter mode
    categories: string[]; // List of categories to show/hide
  };
  titleFilter?: TitleFilterSettings;

  // Advanced Bases filtering integration
  basisQueryPath?: string;

  // Appearance Overrides
  businessHours?: BusinessHoursSettings; // Override global business hours setting
  timelineExpanded?: boolean; // Timeline categories expanded by default

  // New granular view configuration overrides
  slotMinTime?: string; // Format: 'HH:mm' - earliest time to display
  slotMaxTime?: string; // Format: 'HH:mm' - latest time to display
  allDaySlot?: boolean; // Whether to show all-day slot in week/day time-grid views
  allDaySlotMode?: AllDaySlotMode; // Display mode for the all-day row in week/day views ('capped' | 'full' | 'hidden')
  timeGridDayHeaderFormat?: string; // Format for week/day column headers in time-grid views
  weekends?: boolean; // Whether to display weekends
  hiddenDays?: number[]; // Array of day numbers to hide (0=Sunday, 1=Monday, etc.)
  dayMaxEvents?: number | boolean; // Max events per day in month view (true = no limit, false = default, number = limit)

  // General & appearance overrides
  firstDay?: number;
  timeFormat24h?: boolean;
  clickToCreateEventFromMonthView?: boolean;
  displayTimezone?: string | null;
  enableAdvancedCategorization?: boolean;
  enableBackgroundEvents?: boolean;
  showEventInStatusBar?: boolean;
  highlightCurrentOrNextEvent?: boolean;
  dimEndedEvents?: boolean;
  weekNumbers?: boolean;
  categorySettings?: { name: string; color: string }[];
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
  headerToolbar?: false | object;
  footerToolbar?: false | object;
  height?: 'auto' | number | 'parent';
  weatherHide?: boolean;
}

export interface GoogleAccount {
  id: string; // A unique identifier for this account
  email: string; // The user's email for display purposes
  refreshToken: string | null;
  accessToken: string | null;
  expiryDate: number | null;
  /** Space-separated OAuth scopes granted to this account. Used to compute the union scope
   *  when re-authorizing so that adding one provider (e.g. tasks) never revokes another
   *  provider's access (e.g. calendar) on the same Google account. */
  grantedScopes?: string;
}

export interface MicrosoftAccount {
  id: string;
  email: string;
  refreshToken: string | null;
  accessToken: string | null;
  expiryDate: number | null;
}

export interface FcrReminderCompanionSettings {
  enabled: boolean;
  apiUrl: string;
}

/**
 * Which notes calendar date links open and create.
 * - `auto`: a single configured journal when there is no Daily Note calendar, Daily Notes otherwise.
 * - `daily-notes`: always the Daily Notes core plugin (or Periodic Notes).
 * - `journal`: always the named Journals Day journal.
 */
export type DateLinkNoteSource =
  { kind: 'auto' } | { kind: 'daily-notes' } | { kind: 'journal'; journalId: string };

/** A valid {@link DateLinkNoteSource} from stored settings, falling back to `auto`. */
export function normalizeDateLinkNoteSource(value: unknown): DateLinkNoteSource {
  const source = value as Partial<{ kind: string; journalId: unknown }> | null | undefined;
  if (source?.kind === 'daily-notes') return { kind: 'daily-notes' };
  if (source?.kind === 'journal' && typeof source.journalId === 'string' && source.journalId) {
    return { kind: 'journal', journalId: source.journalId };
  }
  return { kind: 'auto' };
}

export interface FullCalendarSettings extends ViewSpanSettings {
  calendarSources: CalendarInfo[];
  /**
   * ID of the calendar pre-selected when creating an event. Undefined or null
   * means "use the first writable calendar in settings order".
   */
  defaultCalendarId?: string | null;
  firstDay: number;
  initialView: {
    desktop: string;
    mobile: string;
  };
  timeFormat24h: boolean;
  clickToCreateEventFromMonthView: boolean;
  displayTimezone: string | null;
  lastSystemTimezone: string | null;
  enableAdvancedCategorization: boolean;
  chrono_analyser_config: InsightsConfig | null;
  categorySettings: { name: string; color: string }[];
  useCustomGoogleClient: boolean;
  googleClientId: string;
  googleClientSecret: string;
  googleUseCopyPasteAuth: boolean;
  googleAccounts: GoogleAccount[];
  useCustomMicrosoftClient: boolean;
  microsoftClientId: string;
  microsoftProxyBaseUrl: string;
  microsoftAccounts: MicrosoftAccount[];
  businessHours: BusinessHoursSettings;
  enableBackgroundEvents: boolean;
  enableReminders: boolean;
  enableDefaultReminder: boolean;
  defaultReminderMinutes: number;
  workspaces: WorkspaceSettings[];
  activeWorkspace: string | null; // Workspace ID, null means default view
  defaultDate?: string;
  showEventInStatusBar: boolean;
  highlightCurrentOrNextEvent: boolean;
  dimEndedEvents: boolean;
  weekNumbers: boolean;
  englishDateFormat: EnglishDateFormatMode;
  enableLivePreview: boolean;

  // New granular view configuration options
  slotMinTime?: string; // Format: 'HH:mm' - earliest time to display
  slotMaxTime?: string; // Format: 'HH:mm' - latest time to display
  allDaySlot?: boolean; // Whether to show all-day slot in week/day time-grid views
  allDaySlotMode?: AllDaySlotMode; // Display mode for the all-day row in week/day views ('capped' | 'full' | 'hidden')
  timeGridDayHeaderFormat?: string; // Format for week/day column headers in time-grid views
  weekends?: boolean; // Whether to display weekends
  hiddenDays?: number[]; // Array of day numbers to hide (0=Sunday, 1=Monday, etc.)
  dayMaxEvents?: number | boolean; // Max events per day in month view (true = no limit, false = default, number = limit)
  slotDuration?: string;
  slotLabelInterval?: string;
  snapDuration?: string;
  headerToolbar?: false | object;
  footerToolbar?: false | object;
  height?: 'auto' | number | 'parent';
  activityWatch: ActivityWatchSettings;
  tasksIntegration: TasksIntegrationSettings;
  milestones: MilestonesSettings;
  enableMonthlyStatsReport: boolean;
  lastMonthlyMilestonesGeneratedMonth: string | null;
  lastMonthlyMilestonesCheckDate: string | null;
  fcrReminderCompanion: FcrReminderCompanionSettings;
  apiTokens?: Record<string, ApiTokenRecord>;
  authorizedTokens?: Record<string, { pluginId: string; reason: string; grantedAt: number }>;

  enableLocalServer: boolean;
  localServerPort: number;

  dev?: number | string;
  milestoneNotifierDuration?: number;

  currentVersion: string | null;
  linkedNotesDirectory: string;
  linkedNoteTemplate: string;
  enableLinkedNoteTemplatesPreset: boolean;
  linkedNoteTemplatesPresets: string[];
  linkedNoteLinkStrategy: LinkedNoteLinkStrategy;
  taskBacklogLastProviderId: string;
  caldavTaskInboxLastCalendarId: string;
  weatherCity: string;
  weatherLatitude: number | null;
  weatherLongitude: number | null;
  weatherHide: boolean;
  weatherInputMode: 'city' | 'coords';
  weatherUnit?: 'C' | 'F';
  useLegacyPlaintextCredentials: boolean;
  githubToken: string | null;
  availabilityGistId: string | null;
  availabilityExportPath: string;
  breakTimer: BreakTimerSettings;
  availabilityDefaultTimeRange: { startTime: string; endTime: string };
  openDailyNoteOnDateClick: boolean;
  confirmBeforeCreatingDailyNote: boolean;
  /** Which notes calendar date links open and create. */
  dateLinkNoteSource: DateLinkNoteSource;
  agent: AgentSettings;
  sidebarConfig: SidebarSettings;
  keyboard: KeyboardSettings;
}

export interface KeyboardSettings {
  enabled: boolean;
  showHints: boolean;
  overrides: Record<string, string[]>;
}

export type AgentMode = 'byok' | 'managed';

export interface ManagedAgentSettings {
  gatewayUrl?: string;
  principalId?: string;
  activationId?: string;
  keyId?: string;
  /** Sticky record of the first trial principal activated in this vault (survives license changes/deactivations). */
  trialPrincipalId?: string;
  /** Device keyId owning trialPrincipalId; allows same-device reconnect while blocking duplicate cross-device trials. */
  trialKeyId?: string;
  licenseKeyMasked?: string;
  planTier?: 'trial' | 'pro' | 'power';
  currentPeriodEnd?: string;
  onboardingAcknowledged?: boolean;
}

export interface AgentSettings {
  enabled: boolean;
  mode?: AgentMode;
  endpointUrl: string;
  model: string;
  apiKey?: string;
  temperature?: number;
  specUrl: string;
  maxRetries: number;
  timeoutMs: number;
  managed?: ManagedAgentSettings;
}

export interface SidebarSettings {
  enabled: boolean;
  width: number;
  isCollapsed: boolean;
  collapsedModules: Record<string, boolean>;
  moduleOrder: string[];
}

export interface BreakTimerSettings {
  enabled: boolean;
  intervalMins: number;
  idleThresholdMins: number;
  breakDurationSecs: number;
}

export const REMOTE_AGENT_ASSET_BASE_URL = 'https://fcr-cdn.plugin-fcr.workers.dev/assets/agent';
export const DEFAULT_AGENT_SPEC_URL = `${REMOTE_AGENT_ASSET_BASE_URL}/agent-spec.md`;

export const DEFAULT_SETTINGS: FullCalendarSettings = {
  sidebarConfig: {
    enabled: true,
    width: 290,
    isCollapsed: false,
    collapsedModules: {
      'mini-month': false,
      'up-next': false,
      'task-backlog': false,
      agent: false
    },
    moduleOrder: ['mini-month', 'up-next', 'task-backlog', 'agent']
  },
  keyboard: {
    enabled: true,
    showHints: true,
    overrides: {}
  },
  githubToken: null,
  availabilityGistId: null,
  availabilityExportPath: '',
  availabilityDefaultTimeRange: { startTime: '09:00', endTime: '17:00' },
  useLegacyPlaintextCredentials: false,
  calendarSources: [],
  defaultCalendarId: null,
  firstDay: 0,
  initialView: {
    desktop: 'timeGridWeek',
    mobile: 'timeGrid3Days'
  },
  timeFormat24h: false,
  clickToCreateEventFromMonthView: true,
  displayTimezone: null,
  lastSystemTimezone: null,
  enableAdvancedCategorization: false,
  chrono_analyser_config: null,
  categorySettings: [],
  useCustomGoogleClient: false,
  googleClientId: '',
  googleClientSecret: '',
  googleUseCopyPasteAuth: false,
  googleAccounts: [],
  useCustomMicrosoftClient: false,
  microsoftClientId: '',
  microsoftProxyBaseUrl: '',
  microsoftAccounts: [],
  businessHours: {
    enabled: false,
    daysOfWeek: [1, 2, 3, 4, 5], // Monday to Friday
    startTime: '09:00',
    endTime: '17:00'
  },
  enableBackgroundEvents: true,
  enableReminders: true,
  workspaces: [],
  activeWorkspace: null,
  showEventInStatusBar: false,
  highlightCurrentOrNextEvent: true,
  dimEndedEvents: false,
  weekNumbers: false,
  englishDateFormat: 'auto',
  enableLivePreview: true,

  // New granular view configuration defaults
  slotMinTime: '00:00', // Show all hours by default
  slotMaxTime: '24:00', // Show all hours by default
  slotDuration: '00:30:00',
  slotLabelInterval: '',
  snapDuration: '',
  allDaySlot: true, // Show all-day row in week/day views by default
  allDaySlotMode: 'capped', // Default to capped all-day row (5 rows, +more) so users discover the mode
  timeGridDayHeaderFormat: 'auto', // Follow regional date format by default
  weekends: true, // Show weekends by default
  hiddenDays: [], // Show all days by default
  dayMaxEvents: false, // Use FullCalendar default behavior
  activityWatch: {
    enabled: false,
    apiUrl: 'http://127.0.0.1:5600',
    lastSyncTime: 0,
    autoSyncEnabled: false,
    autoSyncIntervalMins: 10,
    targetCalendarId: '',
    syncStrategy: 'auto',
    customDateStart: '',
    customDateEnd: '',
    profiles: []
  },
  tasksIntegration: {
    backlogDateTarget: 'scheduledDate',
    calendarDisplayDateTarget: 'scheduledDate',
    openEditModalAfterBacklogDrop: false,
    taskDisplayFormat: 'dayPlanner',
    includeGlobalQueryInBacklog: false,
    backlogQuery: ''
  },
  milestones: {
    counters: {},
    unlockedAt: {},
    shown: {}
  },
  enableMonthlyStatsReport: false,
  lastMonthlyMilestonesGeneratedMonth: null,
  lastMonthlyMilestonesCheckDate: null,
  fcrReminderCompanion: {
    enabled: false,
    apiUrl: 'http://127.0.0.1:45677'
  },
  apiTokens: {},
  authorizedTokens: {},
  enableLocalServer: false,
  localServerPort: 8540,
  milestoneNotifierDuration: 8000,

  enableDefaultReminder: true,
  defaultReminderMinutes: 10,
  currentVersion: null,
  linkedNotesDirectory: '',
  linkedNoteLinkStrategy: 'deadline',
  taskBacklogLastProviderId: '',
  caldavTaskInboxLastCalendarId: '',
  weatherCity: '',
  weatherLatitude: null,
  weatherLongitude: null,
  weatherHide: false,
  weatherInputMode: 'city',
  weatherUnit: 'C',
  linkedNoteTemplate:
    '# {{title}}\n\n**Date**: {{date}}\n**Time**: {{timeString}}\n**Location**: {{location}}\n**Calendar**: {{calendarName}}\n\n## Description\n{{description}}\n\n## Notes\n- ',
  enableLinkedNoteTemplatesPreset: false,
  linkedNoteTemplatesPresets: [],
  openDailyNoteOnDateClick: false,
  confirmBeforeCreatingDailyNote: true,
  dateLinkNoteSource: { kind: 'auto' },
  breakTimer: {
    enabled: false,
    intervalMins: 60,
    idleThresholdMins: 30,
    breakDurationSecs: 30
  },
  agent: {
    enabled: true,
    mode: 'managed',
    endpointUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: '',
    specUrl: DEFAULT_AGENT_SPEC_URL,
    maxRetries: 3,
    timeoutMs: 60000
  }
};

// Utility functions for workspace management
export function generateWorkspaceId(): string {
  return `workspace_${Math.random().toString(36).slice(2, 11)}`;
}

export function createDefaultWorkspace(name: string): WorkspaceSettings {
  return {
    id: generateWorkspaceId(),
    name: name,
    defaultView: undefined,
    defaultDate: undefined,
    visibleCalendars: undefined,
    categoryFilter: undefined,
    basisQueryPath: undefined,
    businessHours: undefined,
    timelineExpanded: undefined
  };
}

export function getActiveWorkspace(settings: FullCalendarSettings): WorkspaceSettings | null {
  if (!settings.activeWorkspace) return null;
  return settings.workspaces.find(w => w.id === settings.activeWorkspace) || null;
}
