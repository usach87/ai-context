import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig } from '../../config.mjs';
import { resolveReportMode, sessionForMode, openTelemetryAdapter } from './index.mjs';

const sid='66666666-6666-4666-8666-666666666666';
test('agent-independent defaults and no trace provider require no vendor identity',()=>{
  assert.deepEqual(defaultConfig('/example').telemetry,{enabled:true});
  for (const env of [{},{CLAUDE_CODE_SESSION_ID:'invalid'},{CURSOR_SESSION_ID:sid},{CODEX_SESSION_ID:'invalid'},
    {CODEX_SESSION_ID:sid,CLAUDE_CODE_SESSION_ID:sid}]) {
    assert.equal(resolveReportMode('auto',env),'manual');
    assert.equal(sessionForMode('manual',env),null);
    assert.equal(openTelemetryAdapter('manual','/example',{},null),null);
  }
  assert.equal(resolveReportMode('manual',{CODEX_SESSION_ID:sid}),'manual');
});
test('existing adapter is selected only for recognized identity; legacy explicit mode remains valid',()=>{
  assert.equal(resolveReportMode('auto',{CODEX_SESSION_ID:sid}),'codex');
  assert.equal(resolveReportMode('auto',{CODEX_THREAD_ID:sid}),'codex');
  assert.equal(sessionForMode('codex',{CODEX_SESSION_ID:sid}),sid);
  assert.throws(()=>sessionForMode('codex',{}),/No active session/);
  assert.equal(resolveReportMode('auto',{CLAUDE_CODE_SESSION_ID:sid}),'claude');
  assert.equal(sessionForMode('claude',{CLAUDE_CODE_SESSION_ID:sid}),sid);
  assert.throws(()=>sessionForMode('claude',{CODEX_SESSION_ID:sid}),/No active session/);
  assert.throws(()=>resolveReportMode('cursor',{}),/Invalid report mode/);
});

test('adapter validates persisted identity and exposes trace reader contract',()=>{
  assert.throws(()=>openTelemetryAdapter('codex','/example',{},'not-a-uuid'),/Invalid telemetry adapter/);
  for (const mode of ['codex','claude']) {
    assert.throws(()=>openTelemetryAdapter(mode,'/example',{},'not-a-uuid'),/Invalid telemetry adapter/);
    const reader = openTelemetryAdapter(mode,'/example',{},sid);
    for (const method of ['readRoot','collect','verified','actions','model']) {
      assert.equal(typeof reader[method],'function',mode+'.'+method);
    }
  }
});
