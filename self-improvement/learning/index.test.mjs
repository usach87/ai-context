import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
const githubEvents = (...args) => normalizeGitHubEvents(...args, 'example-org/example-project');
import { archiveRun, normalizeTask, normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { appendFeedback, githubEvents as normalizeGitHubEvents, manualEvent } from '../feedback/index.mjs';
import { buildSnapshot, hash, prepare, readProposal, saveProposal } from './index.mjs';

function stateFor(t) {
  const state = mkdtempSync(join(tmpdir(), 'example-learning-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  return state;
}

function addRun(state, issue, serial, options = {}) {
  const runId = serial.toString(16).padStart(64, '0');
  const task = normalizeTask({ category: 'bug', acceptanceCriteria: [{ id: 'c1', description: 'Fix' }] });
  const outcome = normalizeOutcome(task, options.outcome);
  const report = {
    schemaVersion: 2, issue, runId, recordedAt: new Date(1700000000000 + serial * 1000).toISOString(),
    task, outcome, configuration: { baseCommit: 'base', instructionsHash: 'config', model: 'model' },
    summary: 'x'.repeat(500), status: 'completed', findings: [], checks: [], decisions: [],
    usage: null, actions: [{ arguments: 'private raw trace' }], ...options.report,
  };
  archiveRun(state, issue, runId, JSON.stringify(report), 'private raw trace');
  return { issue, runId, ref: 'run:' + issue + ':' + runId };
}

function proposal(refs, options = {}) {
  return {
    kind: 'test', scope: 'single-incident', title: 'Regression test', evidenceRefs: refs,
    observation: 'Observed missing coverage', hypothesis: 'A test could catch the regression',
    uncertainty: 'One known incident', targetPath: 'tests/example.test.mjs',
    proposedChange: 'Add coverage', expectedEffect: 'Detect regression', risks: 'Fixture bias',
    evaluations: [{ task: 'Replay input', criterion: 'Regression detected', regression: 'Valid input works' }],
    ...options,
  };
}

test('snapshot uses immutable v2 runs, bounded evidence, distinct issues and unknown metrics', t => {
  const state = stateFor(t);
  const first = addRun(state, 1, 1);
  addRun(state, 1, 2, { report: { usage: { total_tokens: 50 } } });
  addRun(state, 2, 3, { outcome: { revisionCount: 0 } });
  archiveRun(state, 3, 'a'.repeat(64), JSON.stringify({ issue: 3, schemaVersion: 1 }), null);
  writeFileSync(join(state, 'issue-99-report.json'), 'invalid latest alias');
  const event = manualEvent(first.issue, first.runId, {
    type: 'user-feedback', source: 'user', status: 'accepted', note: 'Confirmed', reference: 'User reply',
  });
  appendFeedback(state, first.issue, first.runId, [event]);
  const snapshot = buildSnapshot(state);
  assert.equal(snapshot.coverage.distinctIssues, 2);
  assert.equal(snapshot.coverage.ignoredLegacyV1, 1);
  assert.equal(snapshot.coverage.selectedRuns, 3);
  assert.deepEqual(snapshot.metrics.tokens, { known: 1, unknown: 2, sum: 50 });
  assert.deepEqual(snapshot.metrics.revisions, { known: 1, unknown: 2, sum: 0 });
  assert.equal(snapshot.metrics.observedUserAcceptance, 1);
  assert.equal(snapshot.runs[0].issue, 2);
  assert.equal(snapshot.runs[0].summary.length, 350);
  assert.ok(!JSON.stringify(snapshot).includes('private raw trace'));
  assert.deepEqual(snapshot, buildSnapshot(state));
  const limited = buildSnapshot(state, 1);
  assert.equal(limited.coverage.outOfWindowFeedback, 1);
  assert.equal(limited.coverage.excludedRuns, 2);
  assert.throws(() => buildSnapshot(state, 51), /Limit/);
});

test('CI failure history is not acceptance; orphan feedback is counted', t => {
  const state = stateFor(t);
  const run = addRun(state, 4, 4);
  const other = addRun(state, 5, 5);
  const sha = 'b'.repeat(40);
  const pr = {
    number: 9, headRefOid: sha, state: 'MERGED', url: 'https://github.com/example-org/example-project/pull/9',
    statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }], reviews: [],
  };
  appendFeedback(state, run.issue, run.runId, githubEvents(run.issue, run.runId, 9, sha, pr));
  pr.statusCheckRollup[0].conclusion = 'SUCCESS';
  appendFeedback(state, run.issue, run.runId, githubEvents(run.issue, run.runId, 9, sha, pr));
  appendFeedback(state, other.issue, other.runId, [manualEvent(other.issue, other.runId, {
    type: 'correction', source: 'agent', status: 'required', note: 'Fix', reference: 'Check',
  })]);
  rmSync(join(state, 'reports', 'issue-5-run-' + other.runId + '.json'));
  const snapshot = buildSnapshot(state);
  assert.equal(snapshot.metrics.observedCiFailures, 1);
  assert.equal(snapshot.metrics.observedUserAcceptance, 0);
  assert.equal(snapshot.coverage.orphanFeedback, 1);
});

test('snapshot and proposals are immutable, evidence linked and non-activating', t => {
  const state = stateFor(t);
  const run = addRun(state, 1, 1);
  const original = join(state, 'reports', 'issue-1-run-' + run.runId + '.json');
  const text = readFileSync(original, 'utf8');
  appendFeedback(state, run.issue, run.runId, [manualEvent(run.issue, run.runId, {
    type: 'regression', source: 'agent', status: 'confirmed', note: 'Failed', reference: 'Test',
  })]);
  const { snapshot, path } = prepare(state);
  assert.equal(prepare(state).path, path);
  const feedbackRef = snapshot.runs[0].feedback.items[0].ref;
  const input = proposal([run.ref, feedbackRef]);
  const saved = saveProposal(state, snapshot.snapshotId, input);
  assert.equal(saved.artifact.status, 'PROPOSED');
  assert.equal(saveProposal(state, snapshot.snapshotId, input).path, saved.path);
  assert.equal(readFileSync(original, 'utf8'), text);
  for (const bad of [
    proposal([feedbackRef]), proposal([run.ref, 'feedback:unknown']), proposal([run.ref, run.ref]),
    proposal([run.ref], { status: 'ACTIVE' }), proposal([run.ref], { kind: 'instruction' }),
    proposal([run.ref], { targetPath: '../AGENTS.md' }), proposal([run.ref], { targetPath: 'AGENTS.md' }),
    proposal([run.ref], { evaluations: [] }),
    proposal([run.ref], { targetPath: '.github/workflows/ci.yml' }),
    proposal([run.ref], { targetPath: 'src/features/stories/index.ts' }),
  ]) {
    assert.throws(() => saveProposal(state, snapshot.snapshotId, bad));
  }
  writeFileSync(path, JSON.stringify({ ...snapshot, runs: [] }));
  assert.throws(() => saveProposal(state, snapshot.snapshotId, input), /integrity/);
});

test('generalization needs five distinct issues in corpus and two distinct cited issues', t => {
  const state = stateFor(t);
  const first = addRun(state, 1, 1);
  const retry = addRun(state, 1, 2);
  const second = addRun(state, 2, 3);
  const a = prepare(state).snapshot;
  const input = proposal([first.ref, second.ref], {
    scope: 'recurring', kind: 'instruction', targetPath: 'AGENTS.md',
  });
  assert.throws(() => saveProposal(state, a.snapshotId, input), /Recurring/);
  for (let issue = 3; issue <= 5; issue++) { addRun(state, issue, issue + 1); }
  const b = prepare(state).snapshot;
  assert.throws(() => saveProposal(state, b.snapshotId, { ...input, evidenceRefs: [first.ref, retry.ref] }),
    /Recurring/);
  assert.equal(saveProposal(state, b.snapshotId, input).artifact.distinctIssues, 2);
});

test('agent files get their own kind, protected ones are refused, earlier records stay readable', t => {
  const state = stateFor(t);
  const refs = [];
  for (let issue = 1; issue <= 5; issue++) { refs.push(addRun(state, issue, issue).ref); }
  const { snapshot } = prepare(state);
  const save = (targetPath, kind, scope = 'recurring') => saveProposal(state, snapshot.snapshotId,
    proposal(scope === 'recurring' ? refs.slice(0, 2) : [refs[0]], { scope, kind, targetPath }));
  for (const [path, kind] of [['CLAUDE.md', 'instruction'], ['packages/app/AGENTS.override.md', 'instruction'],
    ['.claude/rules/style.md', 'instruction'], ['.claude/skills/build/SKILL.md', 'skill'], ['.agents/skills/build/run.mjs', 'skill']]) {
    assert.equal(save(path, kind).artifact.kind, kind);
    assert.throws(() => save(path, 'documentation'), /kind does not match/, path);
    assert.throws(() => save(path, kind, 'single-incident'), /Single incidents/, path);
  }
  for (const path of ['.claude/settings.json', '.claude/agents/qa.md', '.claude/hooks/check.sh', '.codex/config.toml',
    'packages/app/.codex/config.toml', '.agents/skills/task-reporting/SKILL.md']) {
    for (const kind of ['documentation', 'tooling', 'skill', 'instruction']) {
      assert.throws(() => save(path, kind), /Protected agent/, path);
    }
  }
  const agents = [{ name: 'example', instructions: ['EXAMPLE.md'], settings: ['.example/'] }];
  const custom = targetPath => saveProposal(state, snapshot.snapshotId,
    proposal(refs.slice(0, 2), { scope: 'recurring', kind: 'instruction', targetPath }), agents);
  const { proposalId: customId } = custom('EXAMPLE.md').artifact;
  assert.equal(readProposal(state, customId).proposal.kind, 'instruction');
  assert.throws(() => custom('.example/config.json'), /Protected agent/);
  // Records of earlier versions classified these files as documentation.
  for (const targetPath of ['CLAUDE.md', '.claude/agents/qa.md']) {
    const { proposalId: ignored, ...payload } = save('docs/guide.md', 'documentation').artifact;
    const earlier = { ...payload, targetPath };
    const proposalId = hash(earlier);
    writeFileSync(join(state, 'learning/proposals', proposalId + '.json'), JSON.stringify({ ...earlier, proposalId }));
    assert.equal(readProposal(state, proposalId).proposal.targetPath, targetPath);
  }
  for (const [targetPath, kind] of [['.codex/config.toml', 'instruction'], ['.codex/agents/qa.md', 'documentation'],
    ['.agents/skills/learning-agent/SKILL.md', 'skill']]) {
    const { proposalId: ignored, ...payload } = save('docs/guide.md', 'documentation').artifact;
    const forged = { ...payload, targetPath, kind };
    const proposalId = hash(forged);
    writeFileSync(join(state, 'learning/proposals', proposalId + '.json'), JSON.stringify({ ...forged, proposalId }));
    assert.throws(() => readProposal(state, proposalId), /Protected agent/, targetPath);
  }
});

test('corrupt archives and feedback fail closed; empty corpus does not invent outcomes', t => {
  const state = stateFor(t);
  assert.equal(buildSnapshot(state).metrics.tokens.sum, null);
  const run = addRun(state, 1, 1);
  const path = join(state, 'reports', 'issue-1-run-' + run.runId + '.json');
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(original), issue: 2 }));
  assert.throws(() => buildSnapshot(state), /identity/);
  writeFileSync(path, original);
  writeFileSync(join(state, 'feedback.jsonl'), '{"partial":');
  assert.throws(() => buildSnapshot(state), /Incomplete/);
});

test('snapshot budget bounds retained run JSON and reports omitted coverage', t => {
  const state = stateFor(t);
  const long = 'x'.repeat(350);
  for (let i = 1; i <= 50; i++) {
    addRun(state, i, i, { report: {
      findings: Array.from({ length: 8 }, () => ({ id: long, role: long, summary: long })),
      checks: Array.from({ length: 8 }, () => ({ name: long, result: long })),
      decisions: Array.from({ length: 8 }, () => ({ findingId: long, status: long, reason: long })),
    } });
  }
  const { coverage, runs } = buildSnapshot(state, 50);
  assert.ok(coverage.runBytes <= coverage.maxRunBytes);
  assert.ok(coverage.byteBudgetExcludedRuns > 0);
  assert.equal(runs.length + coverage.byteBudgetExcludedRuns, 50);
  assert.equal(runs[0].issue, 50);
});
