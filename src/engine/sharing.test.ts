import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SharingCapability } from '../shared/protocol.js';
import { loadAccountEntries, unusableAccountFolders } from './accounts.js';
import { syncSecondaryGeminiConfig, writeManagedManifest } from './adapters/gemini-common.js';
import { OTHER_CHATS_RULE_BLOCK } from '../shared/other-chats-rule.js';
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
    expect(applySharing(badClaudePlan, home)).toMatchObject({ ok: false, stale: false, error: expect.stringContaining('Cannot read') });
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
    expect(applySharing(badGemPlan, home).ok).toBe(false);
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

  it('handles leftover pending on retry and revert (3 & 4) and never throws on unreadable/non-dir account folders (5)', () => {
    const home = makeHome();
    const primary = path.join(home, '.claude');
    fs.mkdirSync(primary, { recursive: true });
    fs.writeFileSync(path.join(primary, 'settings.json'), '{"main":true}\n');

    // #3 & #4: Simulate a half-applied pending manifest left behind after settings.json was moved to .pre-share and link failed.
    const secRetry = path.join(home, '.claude-retry');
    fs.mkdirSync(path.join(secRetry, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(secRetry, 'settings.json.pre-share'), '{"mine":true}\n');
    const halfPending = {
      version: 1,
      provider: 'claude',
      ops: [
        { kind: 'set_aside', from: path.join(secRetry, 'settings.json'), to: path.join(secRetry, 'settings.json.pre-share') },
        { kind: 'link', path: path.join(secRetry, 'settings.json'), target: path.join(primary, 'settings.json') },
      ],
      finalClaudeManifest: {
        version: 1,
        choices: { settings: true, tools: false, sessions: false },
        links: ['settings.json'],
        setAside: [{ origPath: path.join(secRetry, 'settings.json'), asidePath: path.join(secRetry, 'settings.json.pre-share') }],
      },
      deleteManifestWhenDone: false,
    };
    fs.writeFileSync(
      path.join(secRetry, '.orchestrator-managed.json'),
      JSON.stringify({ version: 1, choices: { settings: false, tools: false, sessions: false }, links: [], setAside: [], pending: halfPending }),
    );
    const accRetry = { id: 'c-retry', name: 'Claude Retry', provider: 'claude' as const, configDir: secRetry };

    // Retry ON: plans linking settings.json, clears pending, AND keeps settings.json.pre-share recorded so unticking restores it!
    const retryPlan = planSharing(accRetry, { settings: true, tools: false, sessions: false, separate: false }, home);
    expect(retryPlan.ops.some((o) => o.kind === 'link' && o.item === 'settings.json')).toBe(true);
    expect(applySharing(retryPlan, home).ok).toBe(true);
    const afterRetryManifest = JSON.parse(fs.readFileSync(path.join(secRetry, '.orchestrator-managed.json'), 'utf8')) as {
      pending?: unknown;
      setAside?: { origPath: string; asidePath: string }[];
    };
    expect(afterRetryManifest.pending).toBeUndefined();
    expect(afterRetryManifest.setAside).toEqual([
      { origPath: path.join(secRetry, 'settings.json'), asidePath: path.join(secRetry, 'settings.json.pre-share') },
    ]);
    // Untick now restores settings.json.pre-share!
    const undoAfterRetry = planSharing(accRetry, { settings: false, tools: false, sessions: false, separate: false }, home);
    expect(applySharing(undoAfterRetry, home).ok).toBe(true);
    expect(fs.readFileSync(path.join(secRetry, 'settings.json'), 'utf8')).toBe('{"mine":true}\n');

    // #4: User goes back to old choice (OFF) while leftover pending exists -> restores .pre-share AND clears pending (even when empty plan)!
    const secRevert = path.join(home, '.claude-revert');
    fs.mkdirSync(path.join(secRevert, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(secRevert, 'settings.json'), '{"mine":true}\n');
    fs.writeFileSync(
      path.join(secRevert, '.orchestrator-managed.json'),
      JSON.stringify({
        version: 1,
        choices: { settings: false, tools: false, sessions: false },
        links: [],
        setAside: [],
        pending: {
          ...halfPending,
          ops: [
            { kind: 'set_aside', from: path.join(secRevert, 'settings.json'), to: path.join(secRevert, 'settings.json.pre-share') },
            { kind: 'link', path: path.join(secRevert, 'settings.json'), target: path.join(primary, 'settings.json') },
          ],
          finalClaudeManifest: {
            version: 1,
            choices: { settings: true, tools: false, sessions: false },
            links: ['settings.json'],
            setAside: [{ origPath: path.join(secRevert, 'settings.json'), asidePath: path.join(secRevert, 'settings.json.pre-share') }],
          },
        },
      }),
    );
    const accRevert = { id: 'c-revert', name: 'Claude Revert', provider: 'claude' as const, configDir: secRevert };
    const revertPlan = planSharing(accRevert, { settings: false, tools: false, sessions: false, separate: false }, home);
    expect(applySharing(revertPlan, home).ok).toBe(true);
    // Old pending MUST be gone so next start does NOT link settings.json!
    expect(recoverPendingSharing(accRevert, home)).toBe(false);
    expect(fs.lstatSync(path.join(secRevert, 'settings.json')).isSymbolicLink()).toBe(false);

    // #5: A regular file where an account folder is expected (ENOTDIR) or unreadable dir (EACCES) must NEVER throw in inspectAccountSharing or planSharing.
    const fileInsteadOfDir = path.join(home, '.claude-file');
    fs.writeFileSync(fileInsteadOfDir, 'not a folder');
    const brokenAcc = { id: 'c-file', name: 'Claude File', provider: 'claude' as const, configDir: fileInsteadOfDir };
    expect(() => inspectAccountSharing(brokenAcc, home, undefined, null)).not.toThrow();
    const brokenPlan = planSharing(brokenAcc, { settings: true, tools: false, sessions: false, separate: false }, home);
    expect(brokenPlan.ops).toEqual([]);
    expect(brokenPlan.warnings.length).toBeGreaterThan(0);

    const lockedDir = path.join(home, '.claude-locked');
    fs.mkdirSync(lockedDir, { recursive: true });
    fs.chmodSync(lockedDir, 0o000);
    try {
      const lockedAcc = { id: 'c-locked', name: 'Claude Locked', provider: 'claude' as const, configDir: lockedDir };
      expect(() => inspectAccountSharing(lockedAcc, home, undefined, null)).not.toThrow();
      expect(inspectAccountSharing(lockedAcc, home, undefined, null).warning).toBeTruthy();
      const lockedPlan = planSharing(lockedAcc, { settings: true, tools: false, sessions: false, separate: false }, home);
      expect(lockedPlan.ops).toEqual([]);
      expect(lockedPlan.warnings.length).toBeGreaterThan(0);
    } finally {
      fs.chmodSync(lockedDir, 0o700);
    }

    // #3 live rollback newest-first when apply throws mid-way (after set_aside, before link):
    const secRollback = path.join(home, '.claude-rb');
    fs.mkdirSync(path.join(secRollback, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(secRollback, 'settings.json'), '{"keep":1}\n');
    const accRb = { id: 'c-rb', name: 'Claude RB', provider: 'claude' as const, configDir: secRollback };
    const rbPlan = planSharing(accRb, { settings: true, tools: false, sessions: false, separate: false }, home);
    const symlinkSpy = vi.spyOn(fs, 'symlinkSync').mockImplementation(() => {
      const e = new Error('EPERM') as NodeJS.ErrnoException;
      e.code = 'EPERM';
      throw e;
    });
    try {
      expect(() => applySharing(rbPlan, home)).toThrow(/EPERM/);
    } finally {
      symlinkSpy.mockRestore();
    }
    expect(fs.readFileSync(path.join(secRollback, 'settings.json'), 'utf8')).toBe('{"keep":1}\n');
    expect(fs.existsSync(path.join(secRollback, 'settings.json.pre-share'))).toBe(false);
    expect(fs.existsSync(path.join(secRollback, '.orchestrator-managed.json'))).toBe(false);

    // #6 circular link guard (main item links into secondary account folder):
    const circHome = makeHome();
    const circPrimary = path.join(circHome, '.claude');
    const circSec = path.join(circHome, '.claude-work');
    fs.mkdirSync(circPrimary, { recursive: true });
    fs.mkdirSync(path.join(circSec, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(circSec, 'settings.json'), '{"real":true}\n');
    fs.symlinkSync(path.join(circSec, 'settings.json'), path.join(circPrimary, 'settings.json'));
    const circAcc = { id: 'c-circ', name: 'Claude Work', provider: 'claude' as const, configDir: circSec };
    const circPlan = planSharing(circAcc, { settings: true, tools: false, sessions: false, separate: false }, circHome);
    expect(circPlan.ops).toEqual([]);
    expect(circPlan.warnings.some((w) => w.reason === 'circular_link')).toBe(true);
    expect(fs.readFileSync(path.join(circSec, 'settings.json'), 'utf8')).toBe('{"real":true}\n');

    // Small 1: set aside twice (.pre-share and .pre-share.2) -> unticking restores the LAST (.pre-share.2) one:
    const twiceDir = path.join(home, '.claude-twice');
    fs.mkdirSync(path.join(twiceDir, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(twiceDir, 'settings.json'), '{"v":1}\n');
    const twiceAcc = { id: 'c-twice', name: 'Claude Twice', provider: 'claude' as const, configDir: twiceDir };
    expect(applySharing(planSharing(twiceAcc, { settings: true, tools: false, sessions: false, separate: false }, home), home).ok).toBe(true);
    // Replace symlink with a newer real file, then share again -> sets aside to .pre-share.2
    fs.unlinkSync(path.join(twiceDir, 'settings.json'));
    fs.writeFileSync(path.join(twiceDir, 'settings.json'), '{"v":2}\n');
    expect(applySharing(planSharing(twiceAcc, { settings: true, tools: false, sessions: false, separate: false }, home), home).ok).toBe(true);
    expect(fs.existsSync(path.join(twiceDir, 'settings.json.pre-share.2'))).toBe(true);
    // Untick -> must restore v2 (newest), not v1!
    expect(applySharing(planSharing(twiceAcc, { settings: false, tools: false, sessions: false, separate: false }, home), home).ok).toBe(true);
    expect(fs.readFileSync(path.join(twiceDir, 'settings.json'), 'utf8')).toBe('{"v":2}\n');

    // Small 2 & 3 + #3 Gemini pending: symlinked settings.json left alone; hand-made Gemini link without manifest stays on chat start;
    // and Gemini chat start with pending keeps the new link.
    const gHome = makeHome();
    fs.mkdirSync(path.join(gHome, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(gHome, '.gemini', 'config', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(gHome, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ permissions: { deny: ['rm -rf /'], allow: ['Read'] } }));
    const gSec = path.join(gHome, '.gemini-work');
    fs.mkdirSync(path.join(gSec, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(gSec, '.gemini', 'config'), { recursive: true });
    const extTarget = path.join(gHome, 'my-settings.json');
    fs.writeFileSync(extTarget, '{"custom":true}\n');
    fs.symlinkSync(extTarget, path.join(gSec, '.gemini', 'antigravity-cli', 'settings.json'));
    fs.symlinkSync(path.join(gHome, '.gemini', 'config', 'rules'), path.join(gSec, '.gemini', 'config', 'rules'));
    const gAcc = { id: 'g-work', name: 'Gemini Work', provider: 'gemini' as const, configDir: gSec };
    // Hand-made link without manifest shows as linkedAlready
    expect(inspectAccountSharing(gAcc, gHome, undefined, null).settings).toEqual({ on: true, linkedAlready: true });
    // Plan warns about symlinked settings.json and emits NO sync_settings op
    const gPlan = planSharing(gAcc, { settings: true, tools: false, sessions: false, separate: false }, gHome);
    expect(gPlan.ops.some((o) => o.kind === 'sync_settings')).toBe(false);
    expect(gPlan.warnings.some((w) => w.item === 'settings.json' && /symlink/i.test(w.message))).toBe(true);
    // First chat start (syncSecondaryGeminiConfig) preserves BOTH the symlinked settings.json AND the hand-made rules link!
    const syncRes = syncSecondaryGeminiConfig(gAcc, gHome);
    expect(syncRes.warnings.some((w) => /symlink/i.test(w))).toBe(true);
    expect(fs.lstatSync(path.join(gSec, '.gemini', 'antigravity-cli', 'settings.json')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(gSec, '.gemini', 'config', 'rules')).isSymbolicLink()).toBe(true);

    // #3 Gemini chat start with leftover pending does NOT remove a newly created link
    const gPend = path.join(gHome, '.gemini-pend');
    fs.mkdirSync(path.join(gPend, '.gemini', 'config'), { recursive: true });
    fs.mkdirSync(path.join(gPend, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.symlinkSync(path.join(gHome, '.gemini', 'config', 'rules'), path.join(gPend, '.gemini', 'config', 'rules'));
    writeManagedManifest(gPend, {
      shareSettings: false,
      shareRules: false,
      shareTools: false,
      hashes: {},
      links: ['config/rules'],
      pending: { version: 1, provider: 'gemini', ops: [], deleteManifestWhenDone: false },
    });
    syncSecondaryGeminiConfig({ configDir: gPend }, gHome);
    expect(fs.lstatSync(path.join(gPend, '.gemini', 'config', 'rules')).isSymbolicLink()).toBe(true);
  });

  it.each(['claude', 'gemini'] as const)('leaves no folder of a new %s account behind when its Apply fails', (provider) => {
    const home = makeHome();
    fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config', 'skills'), { recursive: true });
    const before = snapshotTree(home);
    const account = { id: null, name: 'New', provider, configDir: path.join(home, `.${provider}-new`) };
    const plan = planSharing(account, { settings: true, tools: true, sessions: false, separate: false }, home, { isNew: true });
    const link = vi.spyOn(fs, 'symlinkSync').mockImplementation(() => {
      throw new Error('EPERM');
    });
    try {
      expect(() => applySharing(plan, home)).toThrow('EPERM');
    } finally {
      link.mockRestore();
    }
    expect(snapshotTree(home)).toEqual(before);
  });

  it('leaves an existing empty Gemini folder as it was when an Apply fails', () => {
    const home = makeHome();
    fs.mkdirSync(path.join(home, '.gemini', 'config', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini-old'));
    const before = snapshotTree(home);
    const plan = planSharing({ id: 'g', name: 'Old', provider: 'gemini', configDir: path.join(home, '.gemini-old') }, { settings: true, tools: true, sessions: false, separate: false }, home);
    const link = vi.spyOn(fs, 'symlinkSync').mockImplementation(() => {
      throw new Error('EPERM');
    });
    try {
      expect(() => applySharing(plan, home)).toThrow('EPERM');
    } finally {
      link.mockRestore();
    }
    expect(snapshotTree(home)).toEqual(before);
  });

  it('does not take a half-made or unreadable folder as an account, says why, and a new Apply finishes the half-made one', () => {
    const home = makeHome();
    const dataDir = path.join(home, 'data');
    fs.mkdirSync(dataDir);
    fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
    const half = path.join(home, '.claude-half');
    const locked = path.join(home, '.claude-locked');
    fs.mkdirSync(path.join(half, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(locked, 'projects'), { recursive: true });
    fs.writeFileSync(
      path.join(half, '.orchestrator-managed.json'),
      JSON.stringify({
        version: 1, choices: { settings: false, tools: false, sessions: false }, links: [], setAside: [],
        pending: { version: 1, provider: 'claude', ops: [], deleteManifestWhenDone: false },
      }),
    );
    const names = () => loadAccountEntries(dataDir, home, '').map((e) => e.name);
    fs.chmodSync(locked, 0o000);
    try {
      expect(names()).toEqual(['Claude']);
      expect(names()).toEqual(['Claude']); // nor at the next start
      expect(unusableAccountFolders(home, new Set()).map((u) => [u.folder, u.reason])).toEqual([
        ['~/.claude-half', expect.stringContaining('not set up completely')],
        ['~/.claude-locked', expect.stringContaining('EACCES')],
      ]);
      expect(unusableAccountFolders(home, new Set([`claude:${fs.realpathSync(half)}`, `claude:${half}`])).map((u) => u.folder)).toEqual(['~/.claude-locked']);
    } finally {
      fs.chmodSync(locked, 0o700);
    }
    const again = planSharing({ id: null, name: 'Half', provider: 'claude', configDir: half }, { settings: false, tools: true, sessions: false, separate: false }, home);
    expect(applySharing(again, home).ok).toBe(true);
    expect(fs.lstatSync(path.join(half, 'skills')).isSymbolicLink()).toBe(true);
    expect(names()).toContain('Claude Half');
  });

  it('still says that a link was there before, and still owns .zshenv, after an Apply that a chat start came between', () => {
    const home = makeHome();
    const rules = path.join(home, '.gemini', 'config', 'rules');
    fs.mkdirSync(rules, { recursive: true });
    const dir = path.join(home, '.gemini-work');
    const link = path.join(dir, '.gemini', 'config', 'rules');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(rules, link);
    const account = { id: 'g', name: 'Work', provider: 'gemini' as const, configDir: dir };
    const manifestFile = path.join(dir, '.gemini', 'config', '.orchestrator-managed.json');
    const final = { shareSettings: true, shareRules: true, shareTools: false, hashes: {}, links: [] };
    writeManagedManifest(dir, {
      shareSettings: false, shareRules: false, shareTools: false, hashes: {},
      pending: { version: 1, provider: 'gemini', ops: [], finalGeminiManifest: final, deleteManifestWhenDone: false },
    });
    syncSecondaryGeminiConfig(account, home);
    expect(recoverPendingSharing(account, home)).toBe(true);
    expect(JSON.parse(fs.readFileSync(manifestFile, 'utf8')).hashes).toHaveProperty('.zshenv');
    expect(syncSecondaryGeminiConfig(account, home).warnings).toEqual([]);

    const choices = { settings: true, tools: false, sessions: false, separate: false };
    expect(applySharing(planSharing(account, choices, home), home).ok).toBe(true);
    const undo = planSharing(account, { ...choices, settings: false }, home);
    expect(undo.ops).toContainEqual(expect.objectContaining({ kind: 'unlink', unclaimed: true, label: expect.stringContaining('(linked already)') }));
  });
});

describe('"My other chats" rule in a Claude account\'s CLAUDE.md', () => {
  const choices = (otherChats: boolean, settings = false) => ({ settings, tools: false, sessions: false, separate: false, otherChats });

  it('writes the block once, changes nothing on a second apply, and on untick removes only the block', () => {
    const home = makeHome();
    const md = path.join(home, '.claude', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(md), { recursive: true });
    const mine = '# My rules\n\n- be short\n';
    fs.writeFileSync(md, mine);
    const main = { id: 'c-main', name: 'Claude', provider: 'claude' as const, configDir: null };

    const plan = planSharing(main, choices(true), home);
    expect(plan.ops).toEqual([expect.objectContaining({ kind: 'rule_block', on: true, path: md, text: OTHER_CHATS_RULE_BLOCK })]);
    expect(fs.readFileSync(md, 'utf8')).toBe(mine); // the preview writes nothing
    expect(applySharing(plan, home).ok).toBe(true);
    expect(fs.readFileSync(md, 'utf8')).toBe(`${mine}\n${OTHER_CHATS_RULE_BLOCK}`);
    expect(inspectAccountSharing(main, home, undefined, null).otherChats).toMatchObject({ on: true, status: 'own', file: '~/.claude/CLAUDE.md' });

    const again = planSharing(main, choices(true), home);
    expect(again.ops).toEqual([]);
    expect(applySharing(again, home).ok).toBe(true);
    expect(fs.readFileSync(md, 'utf8')).toBe(`${mine}\n${OTHER_CHATS_RULE_BLOCK}`);

    // The user writes more after the block; turning it off takes out the block and nothing else.
    const after = '\n## Later\nkeep me\n';
    fs.appendFileSync(md, after);
    const off = planSharing(main, choices(false), home);
    expect(off.ops).toEqual([expect.objectContaining({ kind: 'rule_block', on: false })]);
    expect(applySharing(off, home).ok).toBe(true);
    expect(fs.readFileSync(md, 'utf8')).toBe(mine + after);
    expect(inspectAccountSharing(main, home, undefined, null).otherChats?.on).toBe(false);

    // A file without a final newline, and one with Windows line ends, come back byte for byte too.
    for (const original of ['abc', 'a\r\nb', 'a\r\nb\r\n']) {
      fs.writeFileSync(md, original);
      expect(applySharing(planSharing(main, choices(true), home), home).ok).toBe(true);
      expect(planSharing(main, choices(true), home).ops).toEqual([]);
      expect(applySharing(planSharing(main, choices(false), home), home).ok).toBe(true);
      expect(fs.readFileSync(md, 'utf8')).toBe(original);
    }

    const store = recordAccountConsent(emptyConsentStore(), main, home, choices(true), true, '2026-12-21T10:00:00Z');
    const record = Object.values(parseSharingConsent(serializeSharingConsent(store)).accounts)[0]!;
    expect(record.choices.otherChats).toBe(true);
    expect(record.decidedItems).toContain('otherChats');
  });

  it('writes a symlinked CLAUDE.md at its target, takes it from the main folder when linked there, and leaves the user\'s own rule alone', () => {
    const home = makeHome();
    const kit = path.join(home, 'code', 'kit', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(kit), { recursive: true });
    fs.writeFileSync(kit, '# Kit\n');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Main\n');
    const work = path.join(home, '.claude-work');
    fs.mkdirSync(work, { recursive: true });
    fs.symlinkSync(kit, path.join(work, 'CLAUDE.md'));
    const acc = { id: 'c-work', name: 'Work', provider: 'claude' as const, configDir: work };

    const plan = planSharing(acc, choices(true), home);
    expect(plan.ops).toEqual([expect.objectContaining({ kind: 'rule_block', path: fs.realpathSync(kit), label: 'Add the "My other chats" rule to ~/code/kit/CLAUDE.md' })]);
    expect(applySharing(plan, home).ok).toBe(true);
    expect(fs.lstatSync(path.join(work, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(kit, 'utf8')).toBe(`# Kit\n\n${OTHER_CHATS_RULE_BLOCK}`);

    // Linked to ~/.claude/CLAUDE.md through "Settings and rules": the rule comes from there, nothing is written here.
    const personal = path.join(home, '.claude-personal');
    fs.mkdirSync(personal, { recursive: true });
    fs.symlinkSync(path.join(home, '.claude', 'CLAUDE.md'), path.join(personal, 'CLAUDE.md'));
    const pAcc = { id: 'c-p', name: 'Personal', provider: 'claude' as const, configDir: personal };
    expect(inspectAccountSharing(pAcc, home, undefined, null).otherChats).toMatchObject({ status: 'from_primary', file: '~/.claude/CLAUDE.md' });
    expect(planSharing(pAcc, choices(true, true), home).ops).toEqual([]);

    // The user's own "## My other chats": nothing is written, and the plan says why.
    const own = '# Main\n\n## My other chats\n- my own words\n';
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), own);
    const main = { id: 'c-main', name: 'Claude', provider: 'claude' as const, configDir: null };
    const ownPlan = planSharing(main, choices(true), home);
    expect(ownPlan.ops).toEqual([]);
    expect(ownPlan.warnings[0]?.message).toMatch(/^You have your own rule/);
    expect(applySharing(ownPlan, home).ok).toBe(true);
    expect(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8')).toBe(own);
    expect(inspectAccountSharing(main, home, undefined, null).otherChats?.status).toBe('user_rule');
  });

  it('does not bring back a rule that was turned off while CLAUDE.md was linked to the main one', () => {
    const home = makeHome();
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Main\n');
    const work = path.join(home, '.claude-work');
    fs.mkdirSync(work, { recursive: true });
    const md = path.join(work, 'CLAUDE.md');
    fs.writeFileSync(md, '# Work\n');
    const acc = { id: 'c-work', name: 'Work', provider: 'claude' as const, configDir: work };

    expect(applySharing(planSharing(acc, choices(true), home), home).ok).toBe(true);
    expect(fs.readFileSync(md, 'utf8')).toContain(OTHER_CHATS_RULE_BLOCK);
    // Off, and linked to ~/.claude/CLAUDE.md in the same Apply: the copy set aside loses the block.
    expect(applySharing(planSharing(acc, choices(false, true), home), home).ok).toBe(true);
    expect(fs.lstatSync(md).isSymbolicLink()).toBe(true);
    // The link goes again: the file that comes back has no block.
    expect(applySharing(planSharing(acc, choices(false, false), home), home).ok).toBe(true);
    expect(fs.readFileSync(md, 'utf8')).toBe('# Work\n');
    expect(inspectAccountSharing(acc, home, undefined, null).otherChats).toMatchObject({ on: false, status: 'own' });
  });

  it('undoes the whole Apply when the rule cannot be written, and leaves a file with only a start marker alone', () => {
    const home = makeHome();
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}\n');
    const kitDir = path.join(home, 'kit');
    fs.mkdirSync(kitDir);
    fs.writeFileSync(path.join(kitDir, 'CLAUDE.md'), '# Kit\n');
    const work = path.join(home, '.claude-work');
    fs.mkdirSync(work);
    fs.symlinkSync(path.join(kitDir, 'CLAUDE.md'), path.join(work, 'CLAUDE.md'));
    const acc = { id: 'c-work', name: 'Work', provider: 'claude' as const, configDir: work };
    const before = snapshotTree(home);

    fs.chmodSync(kitDir, 0o555); // the temp file for the write cannot be made next to the target
    try {
      const plan = planSharing(acc, choices(true, true), home);
      expect(plan.ops.map((o) => o.kind)).toEqual(['link', 'rule_block']);
      expect(() => applySharing(plan, home)).toThrow();
    } finally {
      fs.chmodSync(kitDir, 0o755);
    }
    expect(snapshotTree(home)).toEqual(before);

    const halfMarked = '# Kit\n<!-- orchestrator:other-chats (added by Orchestrator; turn it off in its Setup) -->\n## My other chats\n';
    fs.writeFileSync(path.join(kitDir, 'CLAUDE.md'), halfMarked);
    expect(planSharing(acc, choices(true), home).ops).toEqual([]);
    expect(planSharing(acc, choices(false), home).ops).toEqual([]);
    expect(applySharing(planSharing(acc, choices(true), home), home).ok).toBe(true);
    expect(fs.readFileSync(path.join(kitDir, 'CLAUDE.md'), 'utf8')).toBe(halfMarked);
  });
});
