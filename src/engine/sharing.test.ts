import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SharingCapability } from '../shared/protocol.js';
import { writeManagedManifest } from './adapters/gemini-common.js';
import {
  APP_VERSION,
  applySharing,
  emptyConsentStore,
  inspectAccountSharing,
  parseSharingConsent,
  planSharing,
  recordAccountConsent,
  recoverPendingSharing,
  serializeSharingConsent,
  unansweredCapabilities,
} from './sharing.js';

const tmpDirs: string[] = [];
function makeHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-sharing-test-'));
  tmpDirs.push(dir);
  return dir;
}

// Snapshots a directory tree byte-for-byte (paths, file bytes, symlink targets) for exact-undo checks.
function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        out[rel] = `link:${fs.readlinkSync(full)}`;
      } else if (st.isDirectory()) {
        out[rel] = 'dir';
        walk(full, rel);
      } else if (st.isFile()) {
        out[rel] = `file:${fs.readFileSync(full).toString('base64')}`;
      }
    }
  };
  walk(root, '');
  return out;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('sharing planner, writer, undo and recovery', () => {
  it('dry-run writes nothing; existing Claude folder sets conflicts aside to .pre-share, preserves unrecorded .pre-share and restores byte-for-byte on untick', () => {
    const home = makeHome();
    const primary = path.join(home, '.claude');
    const secondary = path.join(home, '.claude-personal');

    // Primary ~/.claude items
    fs.mkdirSync(path.join(primary, 'skills', 's1'), { recursive: true });
    fs.mkdirSync(path.join(primary, 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(primary, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(primary, 'settings.json'), '{"theme":"dark"}\n');
    fs.writeFileSync(path.join(primary, 'CLAUDE.md'), '# Main rules\n');
    fs.writeFileSync(path.join(primary, 'skills', 's1', 'SKILL.md'), 'main skill\n');

    // Existing secondary folder with conflicting settings.json, conflicting skills/, unrecorded .pre-share, and protected files
    fs.mkdirSync(path.join(secondary, 'projects', 'p1'), { recursive: true });
    fs.mkdirSync(path.join(secondary, 'skills'), { recursive: true });
    fs.mkdirSync(path.join(secondary, 'skills.pre-share'), { recursive: true });
    fs.writeFileSync(path.join(secondary, 'settings.json'), '{"personal":true}\n');
    fs.writeFileSync(path.join(secondary, 'skills', 'mine.txt'), 'my own skill\n');
    fs.writeFileSync(path.join(secondary, 'skills.pre-share', 'user-backup.txt'), 'do not touch\n');
    fs.writeFileSync(path.join(secondary, 'history.jsonl'), '{"keep":1}\n');
    fs.writeFileSync(path.join(secondary, '.claude.json'), '{"oauth":"keep"}\n');
    fs.writeFileSync(path.join(secondary, 'projects', 'p1', 'chat.jsonl'), '{"msg":1}\n');

    // Hand-made symlink to ~/.claude/sessions (not created by Orchestrator)
    fs.symlinkSync(path.join(primary, 'sessions'), path.join(secondary, 'sessions'));

    const before = snapshotTree(secondary);
    const acc = { id: 'acc-p', name: 'Claude Personal', provider: 'claude' as const, configDir: secondary };

    // Live disk inspection detects hand-made sessions link as ON + linkedAlready, settings/tools OFF.
    const stateBefore = inspectAccountSharing(acc, home, undefined, null);
    expect(stateBefore.settings).toEqual({ on: false, linkedAlready: false });
    expect(stateBefore.tools).toEqual({ on: false, linkedAlready: false });
    expect(stateBefore.sessions).toEqual({ on: true, linkedAlready: true });

    // Dry-run plan for enabling settings & tools (keeping hand-made sessions on) writes nothing.
    const enablePlan = planSharing(acc, { settings: true, tools: true, sessions: true, separate: false }, home);
    expect(snapshotTree(secondary)).toEqual(before);
    expect(enablePlan.ops.some((o) => o.kind === 'set_aside' && o.to === path.join(secondary, 'settings.json.pre-share'))).toBe(true);
    // Unrecorded skills.pre-share is preserved; conflict goes to skills.pre-share.2!
    expect(enablePlan.ops.some((o) => o.kind === 'set_aside' && o.to === path.join(secondary, 'skills.pre-share.2'))).toBe(true);
    // Hand-made sessions link is untouched (not in ops).
    expect(enablePlan.ops.some((o) => 'item' in o && o.item === 'sessions')).toBe(false);

    // Apply exact plan
    const applied = applySharing(enablePlan, home);
    expect(applied.ok).toBe(true);
    expect(fs.lstatSync(path.join(secondary, 'settings.json')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(secondary, 'settings.json.pre-share'), 'utf8')).toBe('{"personal":true}\n');
    expect(fs.readFileSync(path.join(secondary, 'skills.pre-share', 'user-backup.txt'), 'utf8')).toBe('do not touch\n');
    expect(fs.readFileSync(path.join(secondary, 'skills.pre-share.2', 'mine.txt'), 'utf8')).toBe('my own skill\n');

    // Hand-made sessions link stayed unclaimed!
    const stateAfterEnable = inspectAccountSharing(acc, home, undefined, null);
    expect(stateAfterEnable.settings).toEqual({ on: true, linkedAlready: false });
    expect(stateAfterEnable.tools).toEqual({ on: true, linkedAlready: false });
    expect(stateAfterEnable.sessions).toEqual({ on: true, linkedAlready: true });

    // Unticking settings & tools restores byte-for-byte (keeping hand-made sessions link while sessions stays ticked)
    const undoPlan = planSharing(acc, { settings: false, tools: false, sessions: true, separate: false }, home);
    expect(undoPlan.ops.some((o) => o.kind === 'restore' && o.to === path.join(secondary, 'settings.json'))).toBe(true);
    expect(undoPlan.ops.some((o) => o.kind === 'restore' && o.from === path.join(secondary, 'skills.pre-share.2'))).toBe(true);
    expect(applySharing(undoPlan, home).ok).toBe(true);
    // Still has the hand-made sessions link and untouched unrecorded skills.pre-share; settings & skills restored byte-for-byte
    expect(snapshotTree(secondary)).toEqual(before);

    // Unticking hand-made sessions names it in review as linked already and removes ONLY that link
    const unlinkSessionsPlan = planSharing(acc, { settings: false, tools: false, sessions: false, separate: false }, home);
    const unlinkOp = unlinkSessionsPlan.ops.find((o) => o.kind === 'unlink' && o.item === 'sessions');
    expect(unlinkOp).toBeTruthy();
    expect(unlinkOp?.kind === 'unlink' && unlinkOp.unclaimed).toBe(true);
    expect(unlinkOp?.label).toContain('linked already');
    expect(applySharing(unlinkSessionsPlan, home).ok).toBe(true);
    expect(fs.existsSync(path.join(secondary, 'sessions'))).toBe(false);
    expect(fs.existsSync(path.join(primary, 'sessions'))).toBe(true); // primary untouched
    expect(fs.existsSync(path.join(secondary, '.orchestrator-managed.json'))).toBe(false); // clean folder
    expect(fs.readFileSync(path.join(secondary, 'skills.pre-share', 'user-backup.txt'), 'utf8')).toBe('do not touch\n');
  });

  it('refuses applySharing when disk changes between plan and apply, and skips Claude sessions while a session is running', () => {
    const home = makeHome();
    const primary = path.join(home, '.claude');
    const secondary = path.join(home, '.claude-work2');
    fs.mkdirSync(path.join(primary, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(primary, 'CLAUDE.md'), '# Primary\n');
    fs.mkdirSync(path.join(secondary, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(secondary, 'sessions'), { recursive: true });
    // Active PID (current test process) inside secondary/sessions
    fs.writeFileSync(path.join(secondary, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'live-1' }));

    const acc = { id: 'acc-w2', name: 'Claude Work 2', provider: 'claude' as const, configDir: secondary };
    const plan = planSharing(acc, { settings: true, tools: false, sessions: true, separate: false }, home);
    expect(plan.warnings.some((w) => w.reason === 'running_sessions')).toBe(true);
    expect(plan.ops.some((o) => 'item' in o && o.item === 'sessions')).toBe(false);
    expect(plan.ops.some((o) => o.kind === 'link' && o.item === 'CLAUDE.md')).toBe(true);

    // Mutate disk between plan and apply -> apply must refuse and write nothing!
    fs.writeFileSync(path.join(secondary, 'CLAUDE.md'), '# Edited in between\n');
    const staleRes = applySharing(plan, home);
    expect(staleRes.ok).toBe(false);
    if (!staleRes.ok && staleRes.stale) {
      expect(staleRes.freshPlan.ops.some((o) => o.kind === 'set_aside' && o.item === 'CLAUDE.md')).toBe(true);
    } else {
      throw new Error('expected stale refusal');
    }
    expect(fs.readFileSync(path.join(secondary, 'CLAUDE.md'), 'utf8')).toBe('# Edited in between\n');

    // Re-plan and apply: links CLAUDE.md (setting aside the edit) while leaving running sessions untouched!
    const freshPlan = planSharing(acc, { settings: true, tools: false, sessions: true, separate: false }, home);
    const okRes = applySharing(freshPlan, home);
    expect(okRes.ok).toBe(true);
    expect(fs.lstatSync(path.join(secondary, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(secondary, 'sessions')).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(secondary, 'sessions', `${process.pid}.json`))).toBe(true);
  });

  it('existing Gemini folder sets conflicts aside to .pre-share, preserves user edits on undo, and restores untouched items byte-for-byte', () => {
    const home = makeHome();
    const pGem = path.join(home, '.gemini');
    const sGemHome = path.join(home, '.gemini-personal');
    const sGem = path.join(sGemHome, '.gemini');

    fs.mkdirSync(path.join(pGem, 'config', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(pGem, 'config', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(pGem, 'antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(pGem, 'config', 'AGENTS.md'), '# Main Gemini rules\n');
    fs.writeFileSync(path.join(pGem, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { demo: { command: 'node', args: ['a.js'] } } }, null, 2));
    fs.writeFileSync(path.join(pGem, 'antigravity-cli', 'settings.json'), JSON.stringify({ permissions: { allow: ['read_file(*)'] } }, null, 2));

    // Existing secondary Gemini folder with its own AGENTS.md and rules/
    fs.mkdirSync(path.join(sGem, 'config', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(sGem, 'antigravity-cli', 'conversations'), { recursive: true });
    fs.writeFileSync(path.join(sGem, 'config', 'AGENTS.md'), '# Personal rules\n');
    fs.writeFileSync(path.join(sGem, 'config', 'rules', 'mine.md'), 'personal rule\n');
    fs.writeFileSync(path.join(sGem, 'antigravity-cli', 'conversations', 'c1.db'), 'db-bytes');

    const before = snapshotTree(sGemHome);
    const acc = { id: 'gem-p', name: 'Gemini Personal', provider: 'gemini' as const, configDir: sGemHome };

    // Dry-run does not touch disk
    const planOn = planSharing(acc, { settings: true, tools: true, sessions: false, separate: false }, home);
    expect(snapshotTree(sGemHome)).toEqual(before);
    expect(planOn.ruleNotes).toContain('Before each chat the safety rules, hooks, .zshenv and .gitconfig are brought up to date from ~/.gemini.');
    expect(planOn.ops.some((o) => o.kind === 'set_aside' && o.from === path.join(sGem, 'config', 'AGENTS.md'))).toBe(true);
    expect(planOn.ops.some((o) => o.kind === 'set_aside' && o.from === path.join(sGem, 'config', 'rules'))).toBe(true);
    expect(applySharing(planOn, home).ok).toBe(true);

    expect(fs.readFileSync(path.join(sGem, 'config', 'AGENTS.md'), 'utf8')).toBe('# Main Gemini rules\n');
    expect(fs.readFileSync(path.join(sGem, 'config', 'AGENTS.md.pre-share'), 'utf8')).toBe('# Personal rules\n');
    expect(fs.lstatSync(path.join(sGem, 'config', 'rules')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(sGem, 'config', 'mcp_config.json'))).toBe(true);

    // Untick everything -> restores byte-for-byte!
    const planOff = planSharing(acc, { settings: false, tools: false, sessions: false, separate: false }, home);
    expect(applySharing(planOff, home).ok).toBe(true);
    expect(snapshotTree(sGemHome)).toEqual(before);

    // Enable again, then externally edit mcp_config.json -> unticking keeps user's edited file with a note!
    const planOn2 = planSharing(acc, { settings: false, tools: true, sessions: false, separate: false }, home);
    expect(applySharing(planOn2, home).ok).toBe(true);
    fs.writeFileSync(path.join(sGem, 'config', 'mcp_config.json'), '{"mcpServers":{"custom":{"command":"echo"}}}\n');
    const planOff2 = planSharing(acc, { settings: false, tools: false, sessions: false, separate: false }, home);
    expect(planOff2.warnings.some((w) => w.reason === 'edited_outside' && w.item === 'mcp_config.json')).toBe(true);
    expect(applySharing(planOff2, home).ok).toBe(true);
    expect(fs.readFileSync(path.join(sGem, 'config', 'mcp_config.json'), 'utf8')).toBe('{"mcpServers":{"custom":{"command":"echo"}}}\n');
  });

  it('recovers a mid-apply crash from write-ahead .orchestrator-managed.json and preserves legacy Gemini shareSettings', () => {
    const home = makeHome();
    const primary = path.join(home, '.claude');
    const secondary = path.join(home, '.claude-crash');
    fs.mkdirSync(primary, { recursive: true });
    fs.writeFileSync(path.join(primary, 'CLAUDE.md'), '# Main\n');
    fs.mkdirSync(path.join(secondary, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(secondary, 'CLAUDE.md.pre-share'), '# Old\n');
    // Simulate a crash after set_aside moved CLAUDE.md -> CLAUDE.md.pre-share, before symlink was created.
    fs.writeFileSync(
      path.join(secondary, '.orchestrator-managed.json'),
      JSON.stringify({
        version: 1,
        choices: { settings: false, tools: false, sessions: false },
        links: [],
        setAside: [],
        pending: {
          version: 1,
          provider: 'claude',
          ops: [
            { kind: 'set_aside', from: path.join(secondary, 'CLAUDE.md'), to: path.join(secondary, 'CLAUDE.md.pre-share') },
            { kind: 'link', path: path.join(secondary, 'CLAUDE.md'), target: path.join(primary, 'CLAUDE.md') },
          ],
          finalClaudeManifest: {
            version: 1,
            choices: { settings: true, tools: false, sessions: false },
            links: ['CLAUDE.md'],
            setAside: [{ origPath: path.join(secondary, 'CLAUDE.md'), asidePath: path.join(secondary, 'CLAUDE.md.pre-share') }],
          },
          deleteManifestWhenDone: false,
        },
      }),
    );

    const acc = { id: 'acc-c', name: 'Claude Crash', provider: 'claude' as const, configDir: secondary };
    expect(recoverPendingSharing(acc, home)).toBe(true);
    expect(fs.lstatSync(path.join(secondary, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(recoverPendingSharing(acc, home)).toBe(false); // pending cleared

    // Legacy Gemini manifest with only { shareSettings: true } keeps BOTH settings and tools ON.
    const gemSec = path.join(home, '.gemini-legacy');
    fs.mkdirSync(path.join(gemSec, '.gemini', 'config'), { recursive: true });
    writeManagedManifest(gemSec, { shareSettings: true, hashes: {} });
    const legacyState = inspectAccountSharing({ id: 'g-leg', provider: 'gemini', configDir: gemSec }, home, undefined, null);
    expect(legacyState.settings.on).toBe(true);
    expect(legacyState.tools.on).toBe(true);
  });

  it('consent stores app version and flags only newly added capabilities', () => {
    const home = makeHome();
    const claudeSec = { id: 'a-c', provider: 'claude' as const, configDir: path.join(home, '.claude-p') };
    let store = emptyConsentStore();
    store = recordAccountConsent(
      store,
      claudeSec,
      home,
      { settings: true, tools: true, sessions: false, separate: false, handover: false },
      true,
      '2026-12-20T12:00:00Z',
    );
    const roundTripped = parseSharingConsent(serializeSharingConsent(store));
    const record = Object.values(roundTripped.accounts)[0]!;
    expect(record.appVersion).toBe(APP_VERSION);

    // Normal restart / version bump with the same capabilities -> asks nothing!
    expect(unansweredCapabilities(claudeSec, record, home)).toEqual([]);

    // Future version adds a new capability absent from decidedItems -> flags ONLY that capability!
    const futureCaps = [...record.decidedItems, 'futureCap' as SharingCapability];
    expect(unansweredCapabilities(claudeSec, record, home, futureCaps)).toEqual(['futureCap']);
  });

  it('ignores unrelated folder activity in fingerprint, stops on unreadable manifests for both providers, never overwrites files on crash recovery, and lists new Gemini .zshenv/.gitconfig', () => {
    const home = makeHome();
    const pClaude = path.join(home, '.claude');
    const sClaude = path.join(home, '.claude-busy');
    fs.mkdirSync(path.join(pClaude, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(pClaude, 'CLAUDE.md'), '# Main\n');
    fs.mkdirSync(path.join(sClaude, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(sClaude, 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(sClaude, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(sClaude, '.claude.json'), '{"v":1}\n');

    // 1. Unrelated churn (.claude.json rewrite, sessions churn, files inside linked/set-aside dirs) must NOT cause stale refusal.
    const busyAcc = { id: 'acc-busy', name: 'Claude Busy', provider: 'claude' as const, configDir: sClaude };
    const busyPlan = planSharing(busyAcc, { settings: true, tools: true, sessions: false, separate: false }, home);
    fs.writeFileSync(path.join(sClaude, '.claude.json'), '{"v":2,"ts":12345}\n');
    fs.writeFileSync(path.join(sClaude, 'sessions', '999999.json'), '{"pid":999999}\n');
    fs.writeFileSync(path.join(pClaude, 'skills', 'added.md'), 'new skill\n');
    fs.writeFileSync(path.join(sClaude, 'skills', 'local.md'), 'local skill\n');
    expect(applySharing(busyPlan, home).ok).toBe(true);
    expect(fs.lstatSync(path.join(sClaude, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(sClaude, 'skills.pre-share', 'local.md'))).toBe(true);

    // 2. Unreadable manifest stops both Claude and Gemini with ops: [] and leaves the manifest untouched.
    const badClaude = path.join(home, '.claude-bad');
    fs.mkdirSync(path.join(badClaude, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(badClaude, '.orchestrator-managed.json'), '{not json');
    const badClaudeAcc = { id: 'c-bad', name: 'Claude Bad', provider: 'claude' as const, configDir: badClaude };
    const badClaudePlan = planSharing(badClaudeAcc, { settings: true, tools: true, sessions: false, separate: false }, home);
    expect(badClaudePlan.ops).toEqual([]);
    expect(badClaudePlan.warnings.map((w) => w.reason)).toEqual(['unreadable_manifest']);
    expect(applySharing(badClaudePlan, home).ok).toBe(true);
    expect(fs.readFileSync(path.join(badClaude, '.orchestrator-managed.json'), 'utf8')).toBe('{not json');
    expect(fs.existsSync(path.join(badClaude, 'CLAUDE.md'))).toBe(false);

    const pGem = path.join(home, '.gemini');
    fs.mkdirSync(path.join(pGem, 'config', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(pGem, 'config', 'AGENTS.md'), '# Gem main\n');
    const badGem = path.join(home, '.gemini-bad');
    fs.mkdirSync(path.join(badGem, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(badGem, '.gemini', 'config', '.orchestrator-managed.json'), '{corrupt');
    const badGemAcc = { id: 'g-bad', name: 'Gemini Bad', provider: 'gemini' as const, configDir: badGem };
    const badGemPlan = planSharing(badGemAcc, { settings: true, tools: true, sessions: false, separate: false }, home);
    expect(badGemPlan.ops).toEqual([]);
    expect(badGemPlan.warnings.map((w) => w.reason)).toEqual(['unreadable_manifest']);
    expect(applySharing(badGemPlan, home).ok).toBe(true);
    expect(fs.readFileSync(path.join(badGem, '.gemini', 'config', '.orchestrator-managed.json'), 'utf8')).toBe('{corrupt');

    // 3. Crash recovery never overwrites files created by the owner when prevHash is null, and keeps them out of the manifest.
    const crashGem = path.join(home, '.gemini-crash');
    fs.mkdirSync(path.join(crashGem, '.gemini', 'config'), { recursive: true });
    fs.mkdirSync(path.join(crashGem, '.gemini', 'antigravity-cli'), { recursive: true });
    const agentsPath = path.join(crashGem, '.gemini', 'config', 'AGENTS.md');
    const settingsPath = path.join(crashGem, '.gemini', 'antigravity-cli', 'settings.json');
    fs.writeFileSync(agentsPath, '# Owner wrote this after crash\n');
    fs.writeFileSync(settingsPath, '{"theme":"owner"}\n');
    writeManagedManifest(crashGem, {
      shareSettings: false,
      shareRules: false,
      shareTools: false,
      hashes: {},
      pending: {
        version: 1,
        provider: 'gemini',
        ops: [
          { kind: 'write', path: agentsPath, key: 'AGENTS.md', content: '# From primary\n', hash: 'fakehash', prevHash: null },
          { kind: 'sync_settings', path: settingsPath, content: '{"permissions":{"allow":["read_file(*)"]}}\n', nextHash: 'fakeset', prevHash: null },
        ],
        finalGeminiManifest: {
          shareSettings: true,
          shareRules: true,
          shareTools: false,
          hashes: { 'AGENTS.md': 'fakehash' },
          appliedSettings: { deny: [], ask: [], allow: ['read_file(*)'] },
          createdSettingsJson: true,
        },
        deleteManifestWhenDone: false,
      },
    });
    expect(recoverPendingSharing({ provider: 'gemini', configDir: crashGem }, home)).toBe(true);
    expect(fs.readFileSync(agentsPath, 'utf8')).toBe('# Owner wrote this after crash\n');
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe('{"theme":"owner"}\n');
    const recoveredManifest = JSON.parse(fs.readFileSync(path.join(crashGem, '.gemini', 'config', '.orchestrator-managed.json'), 'utf8')) as {
      hashes?: Record<string, string>;
      appliedSettings?: unknown;
      createdSettingsJson?: boolean;
    };
    expect(recoveredManifest.hashes?.['AGENTS.md']).toBeUndefined();
    expect(recoveredManifest.appliedSettings).toBeUndefined();
    expect(recoveredManifest.createdSettingsJson).toBeUndefined();

    // 5. New Gemini folder review lists .zshenv (and .gitconfig when present) plus the pre-chat sync line.
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Test User\n');
    const newGem = path.join(home, '.gemini-fresh');
    const newGemPlan = planSharing(
      { id: null, name: 'Gemini Fresh', provider: 'gemini', configDir: newGem },
      { settings: false, tools: false, sessions: false, separate: false },
      home,
      { isNew: true },
    );
    expect(newGemPlan.ops.some((o) => o.kind === 'write' && o.key === '.zshenv')).toBe(true);
    expect(newGemPlan.ops.some((o) => o.kind === 'write' && o.key === '.gitconfig')).toBe(true);
    expect(newGemPlan.ruleNotes).toContain('Before each chat the safety rules, hooks, .zshenv and .gitconfig are brought up to date from ~/.gemini.');
  });
});
