// Tests must not pick up the identity of the agent session that runs them: every test that
// needs an interactive adapter sets its own synthetic session variable.
for (const name of ['CODEX_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID']) { delete process.env[name]; }
