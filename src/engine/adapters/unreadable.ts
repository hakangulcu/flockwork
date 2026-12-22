// The lines of a CLI that the app could not read. What stood in one is never kept: it can hold the user's code.

type Json = Record<string, any>;

export interface UnreadableLine {
  type: string; // as the CLI names it
  why: string; // the kind of error
}

// What a line without a type that can be named has. A broken line could have anything there.
const NO_TYPE = 'none';
const typeOf = (type: unknown): string => (typeof type === 'string' && /^[\w.:/-]{1,40}$/.test(type) ? type : NO_TYPE);

export const NOT_JSON: UnreadableLine = { type: NO_TYPE, why: 'not JSON' };
export const failedOn = (type: unknown, error: unknown): UnreadableLine => ({ type: typeOf(type), why: error instanceof Error && /^\w{1,40}$/.test(error.name) ? error.name : 'Error' });

const MAX = 20;

export interface TurnState {
  said: boolean; // the app read a reply or a tool call from it
  odd: string[]; // the types it does not know
}

// The lines of one turn. A CLI writes many that say nothing of the chat, and new ones come with every version: such a line
// counts only when the turn is over and nothing else said what the model did.
export class TurnLines {
  constructor(
    private readonly known: ReadonlySet<string>,
    public state: TurnState = { said: false, odd: [] },
  ) {}

  begins(): void {
    this.state = { said: false, odd: [] };
  }

  said(): void {
    this.state.said = true;
  }

  got(line: Json): void {
    if (!this.known.has(line.type) && this.state.odd.length < MAX) this.state.odd.push(typeOf(line.type));
  }

  ends(): UnreadableLine[] {
    const { said, odd } = this.state;
    this.begins();
    return said ? [] : odd.map((type) => ({ type, why: 'a type that the app does not know' }));
  }
}

// What the app reads, and what it knows to say nothing of the chat (2.1.353).
export const CLAUDE_FILE_LINES: ReadonlySet<string> = new Set(
  (
    'user assistant system attachment permission-mode cost-state custom-title ai-title derived-from session-owner summary progress mode last-prompt queue-operation ' +
    'file-history-snapshot file-history-delta pr-link agent-name bridge-session relocated frame-link tools-used call-started denial-counts history-suppression ' +
    'data-flow-incomplete data-flow-records api-request api-request-route api-request-shape api-request-blob atis-latch isolation-latch artifact-comment-monitor artifact-autoreact-ledger'
  ).split(' '),
);
// Without a screen: what `claude -p` prints.
export const CLAUDE_STREAM_LINES: ReadonlySet<string> = new Set('control_response control_request control_cancel_request assistant stream_event user system rate_limit_event result keep_alive tool_progress tool_use_summary auth_status prompt_suggestion'.split(' '));
// agy's log (1.6.1). Its ERROR_MESSAGE is not among them: the app shows nothing of it.
export const AGY_LOG_LINES: ReadonlySet<string> = new Set(['USER_INPUT', 'PLANNER_RESPONSE', 'GENERIC', 'SYSTEM_MESSAGE', 'CHECKPOINT']);
// Without a screen: ACP's session updates.
export const AGY_UPDATES: ReadonlySet<string> = new Set(
  'agent_message_chunk agent_thought_chunk tool_call tool_call_update usage_update config_option_update available_commands_update user_message_chunk plan plan_update plan_removed current_mode_update session_info_update compaction_update compaction_summary_chunk subagent_update'.split(' '),
);
// Codex (0.167): what its server tells a client, by method, and the items of a turn, by type.
export const CODEX_NOTES: ReadonlySet<string> = new Set(
  (
    'error thread/started thread/status/changed thread/readState/changed thread/archived thread/deleted thread/unarchived thread/closed thread/reverted skills/changed thread/name/updated ' +
    'thread/section/changed thread/attachment/updated thread/goal/updated thread/prediction/updated thread/goal/cleared thread/queue/changed project/changed thread/project/updated ' +
    'thread/environment/connected thread/environment/disconnected thread/settings/updated thread/tokenUsage/updated turn/started hook/started turn/completed hook/completed turn/diff/updated ' +
    'turn/plan/updated item/started item/autoApprovalReview/started item/autoApprovalReview/completed autoApprovalReview/strictReviewRequired item/completed rawResponseItem/completed ' +
    'rawResponse/completed item/agentMessage/delta item/plan/delta command/exec/outputDelta process/outputDelta process/exited item/commandExecution/outputDelta ' +
    'item/commandExecution/terminalInteraction item/fileChange/outputDelta item/fileChange/patchUpdated serverRequest/resolved item/mcpToolCall/progress mcpServer/oauthLogin/completed ' +
    'mcpServer/startupStatus/updated mcpServer/event/stream/notification account/updated account/gatewayOAuth/changed account/rateLimits/updated app/list/updated remoteControl/status/changed ' +
    'fs/changed item/reasoning/summaryTextDelta item/reasoning/summaryPartAdded item/reasoning/textDelta thread/compacted model/rerouted model/verification modelProvider/authRecoveryStarted ' +
    'modelProvider/authRecoveryCompleted turn/moderationMetadata model/safetyBuffering/updated warning guardianWarning deprecationNotice configWarning account/login/completed'
  ).split(' '),
);
export const CODEX_ITEMS: ReadonlySet<string> = new Set(
  (
    'userMessage hookPrompt agentMessage functionCallOutput plan reasoning commandExecution fileChange mcpToolCall dynamicToolCall collabAgentToolCall subAgentActivity webSearch imageView sleep ' +
    'imageGeneration enteredReviewMode exitedReviewMode contextCompaction'
  ).split(' '),
);
// Its session files: the types of a line, and of the events in them.
export const CODEX_FILE_LINES: ReadonlySet<string> = new Set(
  (
    'session_meta response_item event_msg turn_context compacted world_state token_usage_record inter_agent_communication dynamic_tools_updated retained_context security_risk_score realtime_item ' +
    'task_started turn_started task_complete turn_complete turn_aborted item_completed token_count thread_settings_applied thread_rolled_back user_message agent_message agent_reasoning ' +
    'agent_reasoning_raw_content patch_apply_end mcp_tool_call_end web_search_end image_generation_end view_image_tool_call context_compacted sub_agent_activity exec_command_end error warning ' +
    'thread_goal_updated entered_review_mode exited_review_mode'
  ).split(' '),
);
