import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTracking, trackingFor, interventionCount } from './index.mjs';
import { normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { manualEvent } from '../feedback/index.mjs';
import { createRecord, parseRecord, validateRetrospectiveLinks, digest } from '../storage/project-records.mjs';
import { assess } from '../triggers/engine/index.mjs';
import { triggerPolicy } from '../triggers/policy.mjs';
import { buildSnapshot } from '../learning/index.mjs';

const event = (id, category = 'ci-failure') => ({ eventId: id.repeat(64), category });
const task = { category: 'maintenance', complexity: 'small', acceptanceCriteria: [] };
const time = '2026-01-01T00:00:00.000Z';
const make = (n, input = {}, issue = 'task-fixture') => ({
  schemaVersion: 2, issue, runId: n.toString().padStart(8, '0') + '-1111-4111-8111-111111111111',
  summary: 'Fixture report', status: 'completed', recordedAt: time, startedAt: time, source: 'manual',
  task, configuration: { baseCommit: null, instructionsHash: null, model: null, aiContextVersion: '0.4.12' },
  usage: null, usageByRole: { root: null, subagents: null }, outcome: normalizeOutcome(task, input),
  delegations: [], findings: [], checks: [], decisions: [],
});
const track = (coverage, ...events) => ({ coverage, events });
const shared = (report, data) => {
  const payload = manualEvent(report.issue, report.runId, { type: 'intervention', source: 'agent',
    status: data.coverage, data });
  return createRecord('fixture','feedback',{ ...payload, id: digest(JSON.stringify(payload)), recordedAt: time });
};
const records = (...entries) => new Map(entries.map(({key,entry}) => [key,entry]));
const wrap = report => createRecord('fixture','report',report);
const policy = triggerPolicy({ modules: { selfImprovement: true }, storage: { project: { enabled: true } },
  selfImprovement: { triggers: { enabled: true, baseRef: 'refs/heads/main',
  taskVolume: { enabled: false }, qaFailures: { enabled: false }, humanInterventions: { minTasks: 1 } } } });
const signal = r => r.signals.find(x => x.type === 'HUMAN_INTERVENTIONS');

test('complete, partial and legacy unknown are distinct; repeated IDs collapse', () => {
  const partial = make(1,{ interventionTracking: track('partial',event('a'),event('a')) });
  assert.equal(partial.outcome.humanInterventions,null);
  assert.equal(partial.outcome.interventionTracking.events.length,1);
  assert.equal(make(2,{ interventionTracking: track('complete') }).outcome.humanInterventions,0);
  assert.equal(make(3,{ interventionTracking: track('complete',event('a'),event('a')) }).outcome.humanInterventions,1);
  assert.equal(make(4).outcome.humanInterventions,null);
  assert.throws(() => make(5,{ humanInterventions:0, interventionTracking:track('partial') }),/count must match/);
  assert.throws(() => normalizeTracking(track('partial',event('a'),event('a','defect'))),/Conflicting/);
  assert.throws(() => normalizeTracking(track('complete',{...event('a'),message:'private'})),/fields/);
  assert.throws(() => normalizeTracking(track('complete',{eventId:'message',category:'defect'})),/Invalid/);
});

test('historical observations resolve unknown coverage without changing canonical report', () => {
  const original = wrap(make(1));
  const late = shared(original.entry.record,track('complete',event('a')));
  const all = records(original,late);
  validateRetrospectiveLinks(all);
  assert.deepEqual(parseRecord('fixture',original.key,original.content),original.entry);
  assert.equal(original.entry.record.outcome.humanInterventions,null);
  assert.equal(interventionCount(original.entry.record,[late.entry.record]),1);
  const assessment = assess(all,policy);
  assert.equal(signal(assessment).actual,1);
  assert.equal(assessment.coverage.unknownInterventions,0);
  assert.equal(assessment.coverage.knownInterventions,1);
});

test('partial observations trigger distinct tasks, preserve unknowns and deduplicate events across revisions', () => {
  const a=wrap(make(1,{interventionTracking:track('partial',event('a'))}));
  const b=wrap(make(2,{interventionTracking:track('partial',event('a'),event('b'))}));
  const r=assess(records(a,b),policy);
  assert.equal(signal(r).actual,1);
  assert.equal(r.coverage.unknownInterventions,2);
  assert.equal(r.coverage.partialInterventionRuns,2);
  assert.equal(r.coverage.distinctUnreviewedInterventionEvents,2);
  const snapshot=buildSnapshot(null,20,{reports:[a,b].map(x=>({report:x.entry.record,digest:x.entry.checksum})),feedback:[],legacy:0});
  assert.equal(snapshot.metrics.humanInterventions.unknown,2);
  assert.equal(snapshot.metrics.distinctObservedInterventions,2);
});

test('conflicting complete observations, categories and forged feedback are rejected', () => {
  const a=wrap(make(1,{interventionTracking:track('complete',event('a'))}));
  const late=shared(a.entry.record,track('partial',event('b')));
  assert.throws(()=>validateRetrospectiveLinks(records(a,late)),/Conflicting complete/);
  const b=wrap(make(2,{interventionTracking:track('partial',event('a','defect'))}));
  assert.throws(()=>validateRetrospectiveLinks(records(a,b)),/Conflicting intervention category/);
  const bad=createRecord('fixture','feedback',{...late.entry.record,id:'0'.repeat(64)});
  assert.throws(()=>validateRetrospectiveLinks(records(a,bad)),/identity/);
  assert.throws(()=>manualEvent(a.entry.record.issue,a.entry.record.runId,{type:'intervention',source:'user',status:'partial',data:track('partial')}),/agent-reported/);
  assert.throws(()=>trackingFor(make(3,{humanInterventions:0}),[shared(make(3,{humanInterventions:0}),track('complete',event('a'))).entry.record]),/legacy count/);
});

test('late unreviewed intervention is eligible; a reviewed event is not counted twice', () => {
  const a=wrap(make(1,{interventionTracking:track('partial',event('a'))}));
  const b=wrap(make(2,{interventionTracking:track('partial',event('a'))}));
  const history={kind:'retrospective',record:{runRefs:['run:'+a.entry.record.issue+':'+a.entry.record.runId],feedbackRefs:[]}};
  const all=records(a,b); all.set('history',history);
  assert.equal(signal(assess(all,policy)).actual,0);
  const late=shared(a.entry.record,track('partial',event('b')));
  all.set(late.key,late.entry);
  assert.equal(signal(assess(all,policy)).actual,1);
  assert.equal(assess(all,policy).coverage.distinctUnreviewedInterventionEvents,1);
});

test('bounded learning snapshot does not claim complete coverage from omitted feedback', () => {
  const a=wrap(make(1));
  const late=shared(a.entry.record,track('complete',event('a')));
  const unrelated=Array.from({length:12},(_,i)=>({id:String(i+1).padStart(64,'0'),issue:a.entry.record.issue,
    runId:a.entry.record.runId,type:'correction',source:'agent',status:'required',observedAt:null,recordedAt:time,
    data:{note:'Fixture observation',reference:'fixture'}}));
  const snapshot=buildSnapshot(null,20,{reports:[{report:a.entry.record,digest:a.entry.checksum}],
    feedback:[late.entry.record,...unrelated],legacy:0});
  assert.equal(snapshot.coverage.omittedFeedback,1);
  assert.equal(snapshot.metrics.humanInterventions.unknown,1);
  assert.equal(snapshot.metrics.distinctObservedInterventions,undefined);
});
