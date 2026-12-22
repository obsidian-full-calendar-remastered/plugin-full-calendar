import { MilestoneDefinition, MilestoneState } from './types';
import {
  getActionCounter,
  getCounter,
  getSumByProviders,
  countProvidersAtOrAbove,
  computeTotalOps,
  computeActionStreakDays,
  computeDedicatedDays,
  computeDistinctTimezones,
  computeRemoteActiveCount,
  computePerfectWeekProgress,
  computeLocalLiveEventCount,
  getWorkspacesCount,
  getDistinctSourceTypesCount
} from './stats';

const P = 'settings.appearance.milestones.definitions.';

const def = (
  id: string,
  slug: string,
  target: number,
  cur: (state: MilestoneState) => number
): MilestoneDefinition => ({
  id,
  titleKey: `${P}${slug}.title`,
  descriptionKey: `${P}${slug}.description`,
  targetKey: `${P}${slug}.target`,
  compute: state => ({ current: cur(state), target })
});

export const MILESTONE_DEFINITIONS: MilestoneDefinition[] = [
  def('created.total.100', 'createdCentury', 100, s => getActionCounter(s, 'created', 'total')),
  def('created.total.500', 'createdMaster', 500, s => getActionCounter(s, 'created', 'total')),
  def('created.total.5000', 'createdLegend', 5000, s => getActionCounter(s, 'created', 'total')),
  def('deleted.total.100', 'deletedCentury', 100, s => getActionCounter(s, 'deleted', 'total')),
  def('deleted.total.500', 'deletedMaster', 500, s => getActionCounter(s, 'deleted', 'total')),
  def('updated.total.500', 'updatedMaster', 500, s => getActionCounter(s, 'updated', 'total')),
  def('updated.total.5000', 'updatedLegend', 5000, s => getActionCounter(s, 'updated', 'total')),
  def('moved.total.500', 'movedMaster', 500, s => getActionCounter(s, 'moved', 'total')),
  def('created.remote.500', 'remoteArchitect', 500, s =>
    getSumByProviders(s, 'created', ['ical', 'caldav', 'google', 'outlook'])
  ),
  def('created.tasks.1000', 'taskOrchestrator', 1000, s =>
    getSumByProviders(s, 'created', ['tasks', 'tasknotes'])
  ),
  def('created.providers.3x500', 'polyglotBuilder', 3, s =>
    countProvidersAtOrAbove(s, 'created', 500)
  ),
  def('cycle.500x500', 'cycleMaster', 500, s =>
    Math.min(getActionCounter(s, 'created', 'total'), getActionCounter(s, 'deleted', 'total'))
  ),
  def('totalOps.10000', 'opsLegend', 10000, s => computeTotalOps(s)),
  def('habitualPlanner.20', 'habitualPlanner', 20, s => computeActionStreakDays(s)),
  def('dedicated.90days', 'dedicated', 90, s => computeDedicatedDays(s)),
  def('marathoner.100000', 'marathoner', 100000, s => computeTotalOps(s)),
  def('nlpSavant.1000', 'nlpSavant', 1000, s => getCounter(s, 'meta.createdViaNlp')),
  def('globalCitizen.3', 'globalCitizen', 3, s => computeDistinctTimezones(s)),
  def('syncSpecialist.5', 'syncSpecialist', 5, () => computeRemoteActiveCount()),
  def('recurringMaster.30', 'recurringMaster', 30, s =>
    getCounter(s, 'meta.recurringSeriesCreated')
  ),
  def('greatMigration.200', 'greatMigration', 200, s => getActionCounter(s, 'moved', 'total')),
  {
    id: 'perfectionist.week',
    titleKey: `${P}perfectionist.title`,
    descriptionKey: `${P}perfectionist.description`,
    targetKey: `${P}perfectionist.target`,
    compute: state => computePerfectWeekProgress(state)
  },
  def('digitalLibrarian.10000', 'digitalLibrarian', 10000, () => computeLocalLiveEventCount()),
  def('nightOwl', 'nightOwl', 15, s => getCounter(s, 'meta.nightOwlOps')),
  def('earlyBird', 'earlyBird', 15, s => getCounter(s, 'meta.earlyBirdOps')),
  def('weekendWarrior', 'weekendWarrior', 40, s => getCounter(s, 'meta.weekendWarriorOps')),
  def('timezoneNomad', 'timezoneNomad', 5, s => computeDistinctTimezones(s)),
  def('superOrganizer', 'superOrganizer', 5, () => getWorkspacesCount()),
  def('nlpWhisperer', 'nlpWhisperer', 50, s => getCounter(s, 'meta.createdViaNlp')),
  def('powerPlanner', 'powerPlanner', 3, () => getDistinctSourceTypesCount()),
  def('nightOwl.100', 'nightOwl100', 100, s => getCounter(s, 'meta.nightOwlOps')),
  def('earlyBird.100', 'earlyBird100', 100, s => getCounter(s, 'meta.earlyBirdOps')),
  def('weekendWarrior.250', 'weekendWarrior250', 250, s => getCounter(s, 'meta.weekendWarriorOps')),
  def('nlpWhisperer.200', 'nlpWhisperer200', 200, s => getCounter(s, 'meta.createdViaNlp')),
  def('superOrganizer.10', 'superOrganizer10', 10, () => getWorkspacesCount()),
  def('syncSpecialist.8', 'syncSpecialist8', 8, () => computeRemoteActiveCount()),
  def('created.total.25000', 'createdTotal25000', 25000, s =>
    getActionCounter(s, 'created', 'total')
  ),
  def('created.total.100000', 'createdTotal100000', 100000, s =>
    getActionCounter(s, 'created', 'total')
  ),
  def('habitualPlanner.100', 'habitualPlanner100', 100, s => computeActionStreakDays(s)),
  def('dedicated.365days', 'dedicated365', 365, s => computeDedicatedDays(s)),
  def('totalOps.250000', 'totalOps250000', 250000, s => computeTotalOps(s)),
  def('totalOps.1000000', 'totalOps1000000', 1000000, s => computeTotalOps(s)),
  def('devMilestone', 'devMilestone', 1, s => (s.unlockedAt['devMilestone'] ? 1 : 0))
];
