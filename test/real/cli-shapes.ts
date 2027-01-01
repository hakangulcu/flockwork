// What the app knows of the lines that the CLIs write into their session files, for npm run cli-check (2.1.352 to 2.1.354, 1.6.2).
//
// reads: the fields that the adapters read, as name:types, with "!" when every such line has it and "=a,b" for the values
// they tell apart. ignores: the names that they pass over. When a new version writes a name that is in neither, look at
// what it is for, then read it in the adapter or add it to `ignores`. No `ignores`: names in there can be the user's, so an
// unknown one is not reported.
import { AGY_LOG_LINES, CLAUDE_FILE_LINES } from '../../src/engine/adapters/unreadable.js';

export interface Field {
  types: string[];
  must: boolean;
  values: string[] | null;
}
export interface Shape {
  by: string; // which of our files reads it
  reads: Map<string, Field>;
  ignores: Set<string> | null;
  onlyOf: ReadonlyMap<string, string>; // a field that only the results of one tool have -> that tool
}
export interface Known {
  kinds: ReadonlySet<string>;
  shapes: ReadonlyMap<string, Shape>;
}

const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

function shape(by: string, reads: string, ignores?: string, onlyOf: Record<string, string> = {}): Shape {
  const fields = words(reads).map((word): [string, Field] => {
    const [, name, types, must, values] = /^(\w+):([a-z,]+)(!?)(?:=(\S+))?$/.exec(word)!;
    return [name!, { types: types!.split(','), must: must === '!', values: values?.split(',') ?? null }];
  });
  return { by, reads: new Map(fields), ignores: ignores === undefined ? null : new Set(words(ignores)), onlyOf: new Map(Object.entries(onlyOf)) };
}

const HISTORY = 'claude-history.ts';
const AGENTS = 'claude-outside-agents.ts';
const SCREEN = 'claude-screen.ts';
const LOG = 'gemini-log.ts';

// What each line of a chat has besides.
const LINE = 'uuid:string! timestamp:string! isSidechain:boolean! cwd:string! entrypoint:string! version:string!';
const OF_LINE = 'type parentUuid userType sessionId session_id gitBranch slug dataFlowOn agentId toolLimits heldToConnectors';

const claude: Record<string, Shape> = {
  user: shape(
    `${HISTORY}, ${SCREEN}`,
    `${LINE} message:object! isMeta:boolean isCompactSummary:boolean interruptedMessageId:string origin:object toolUseResult:object,array,string`,
    `${OF_LINE} promptId permissionMode promptSource sentAtMs turnOrigin turnPromptId turnPosition clientPlatform turnAttributionKey sourceToolAssistantUUID toolResultScreened ` +
      'permissionDecision serverClassifierContext sandboxed mcpMeta mcpCallNotReadOnly turnCompanion queueSkipSlashCommands queueSkipAttachments toolResultWriteKind rowSource mayNotBeTyped ' +
      'interruptedByCancel isVisibleInTranscriptOnly summarizedTurnPromptUuids invokedSkill sourceToolUseID resultEndsInWaitingNote toolDenialKind toolResultRemedy toolRefusal queueTranscriptOnly ' +
      'toolResultFileRefusal toolResultForClaude toolCallEnded toolDenialAskedLater ownNote reportPointer queuePriority toolResultParts executedInput holdsPersonsWords brief toolEndsTurn hostSaysNotTyped textAuthors',
  ),
  'user message': shape(HISTORY, 'content:string,array!', 'role'),
  'user block text': shape(HISTORY, 'text:string!', 'type'),
  'user block tool_result': shape(HISTORY, 'tool_use_id:string! content:string,array is_error:boolean', 'type'),
  assistant: shape(
    `${HISTORY}, ${SCREEN}`,
    `${LINE} message:object! isApiErrorMessage:boolean`,
    `${OF_LINE} thinkingDurationMs thinkingDisplay serverClassifierRequest apiBlockIndex requestId requestRef requestedModel promptCacheRequested advisorModel effort perTurnEffort madeBy ` +
      'toolInputStreamMs wireToolInputs attributionMcpServer attributionMcpTool attributionSkill attributionAgent attributionPlugin wireIngestContext staysIfReplyIsCut apiError apiErrorParams ' +
      'quotaLimits error apiErrorStatus apiErrorType failedResponseHadNoToolCall supersedesLimitRefusals requestSessionId',
  ),
  'assistant message': shape(
    `${HISTORY}, ${SCREEN}`,
    'id:string! model:string! content:array! usage:object! stop_reason:string=end_turn,tool_use,stop_sequence,max_tokens',
    'type role container stop_sequence stop_details input_transformations diagnostics context_management',
  ),
  'assistant usage': shape(HISTORY, 'input_tokens:number! output_tokens:number! cache_creation_input_tokens:number cache_read_input_tokens:number', 'output_tokens_details server_tool_use service_tier cache_creation inference_geo iterations speed'),
  'assistant block text': shape(HISTORY, 'text:string!', 'type'),
  'assistant block thinking': shape(HISTORY, 'thinking:string!', 'type signature'),
  'assistant block tool_use': shape(HISTORY, 'id:string! name:string! input:object!', 'type caller'),
  'input of Agent': shape(`${HISTORY}, ${AGENTS}`, 'description:string! prompt:string! subagent_type:string'),
  'input of Bash': shape('describe.ts', 'command:string!'),
  'input of Edit': shape('claude-common.ts', 'file_path:string! old_string:string! new_string:string!'),
  'input of Write': shape('claude-common.ts', 'file_path:string! content:string!'),
  'input of SendMessage': shape(HISTORY, 'to:string recipient:string message:string content:string summary:string'),
  'input of SubagentHandback': shape(AGENTS, 'message:string!'),
  'result of Edit': shape('claude-common.ts', 'filePath:string! structuredPatch:array!'),
  'result of Write': shape('claude-common.ts', 'filePath:string! structuredPatch:array! type:string! content:string!'),
  'result of SendMessage': shape(HISTORY, 'success:boolean msg_id:string'),
  'system/turn_duration': shape(`${HISTORY}, ${SCREEN}`, `${LINE} isMeta:boolean`, `${OF_LINE} subtype durationMs messageCount pendingBackgroundAgentCount`),
  'system/stop_hook_summary': shape(
    HISTORY,
    LINE,
    `${OF_LINE} subtype level hookCount hookInfos hookErrors failedHookErrorIndexes hookAdditionalContext preventedContinuation stopReason hasOutput toolUseID`,
  ),
  'system/compact_boundary': shape(HISTORY, `${LINE} isMeta:boolean compactMetadata:object!`, `${OF_LINE} subtype level content logicalParentUuid`),
  'compact metadata': shape(
    HISTORY,
    'postTokens:number!',
    'trigger preTokens cumulativeDroppedTokens durationMs precomputed preCompactDiscoveredTools preservedSegment preservedMessages preCompactOrganizations preCompactOrganizationsCoverStart preCompactNoAgentMessagedLast ' +
      'preCompactArtifactReadVersions runningTurnPrompt runningTurnSends',
  ),
  'system/informational': shape(SCREEN, `${LINE} isMeta:boolean content:string!`, `${OF_LINE} subtype level tag`),
  'attachment/queued_command': shape(`${HISTORY}, ${SCREEN}`, `${LINE} attachment:object!`, `${OF_LINE} rendered renderedRole renderedInHumanTurn placement`),
  'queued command': shape(
    `${HISTORY}, ${SCREEN}`,
    'prompt:string,array! origin:object',
    'type source_uuid delivery_id commandMode timestamp isMeta reminderId rowSource runId reportPointer toolsUsedDelta usage humanTurn inlinedImagePaths forwardedIntent resultEndsInWaitingNote hostsOwnTurn',
  ),
  'origin/peer': shape(
    HISTORY,
    'from:string! handback:boolean msg_id:string verifiedPeerPid:number body:string name:string',
    'kind senderTaskId handbackReportText handbackToolUseId handbackNote fromMode fromSession verifiedLocal hopChain fullHopChain webFetchReport',
  ),
  'cost-state': shape(
    HISTORY,
    'totalCostUSD:number!',
    'type sessionId totalAPIDuration totalAPIDurationWithoutRetries totalToolDuration totalLinesAdded totalLinesRemoved totalDuration startTime modelUsage hasUnknownModelCost',
  ),
  'custom-title': shape(HISTORY, 'customTitle:string!', 'type sessionId'),
  'ai-title': shape(HISTORY, 'aiTitle:string!', 'type sessionId'),
  'permission-mode': shape(SCREEN, 'permissionMode:string!', 'type sessionId'),
  'queue-operation': shape(AGENTS, 'operation:string! timestamp:string! content:string', 'type sessionId reason commandUuid deliveryId'),
  'agent file': shape(
    AGENTS,
    'toolUseId:string parentAgentId:string agentType:string! description:string spawnDepth:number finished:boolean',
    'isBuiltIn launchedWithDefaults launchedOnNamedModel requestShape requestNonInteractive model modelNotNamed pickedEffortModel effort worktreePath spawnedWithWorktree worktreeBranch workflowPhase inWorkflowRun',
  ),
  'journal/result': shape(AGENTS, 'agentId:string! result:string,object,array,number,boolean', 'type key sessionId toolsUsed foreignArtifactContent remoteControlDeviceReport'),
  'session record': shape(
    HISTORY,
    'pid:number! sessionId:string! cwd:string! procStart:string! startedAt:number! status:string=busy,idle,shell,waiting statusUpdatedAt:number,string updatedAt:number,string waitingFor:string name:string entrypoint:string! kind:string!',
    'version peerProtocol peerFeatures pidDomain asksForConvertedSkills messagingSocketPath nameSource nameSince hostSessionId promptedAt bridgeSessionId',
  ),
};

const under = (group: string, names: string): string[] => words(names).map((name) => `${group}${name}`);

export const CLAUDE: Known = {
  shapes: new Map(Object.entries(claude)),
  kinds: new Set([
    ...Object.keys(claude),
    ...CLAUDE_FILE_LINES,
    ...under('system/', 'away_summary local_command subagent_file_changes'),
    ...under('origin/', 'human coordinator task-notification unclassified auto-continuation'),
    ...under(
      'attachment/',
      'agent_listing_delta auto_mode auto_mode_rules batching_reminder_sent budget_usd command_permissions compact_file_reference credential_org critical_system_reminder date ' +
        'deferred_tools_delta deferred_tools_record edited_text_file environment hook_additional_context hook_non_blocking_error hook_success instructions invoked_skills ' +
        'mcp_instructions_delta model prompt_snapshot read_truncation_notice remote_session_change session_context silent_turn_reminder skill_listing task_status thinking_drop total_tokens_reminder',
    ),
    ...under('journal/', 'started launched'),
  ]),
};

const STEP = 'type:string! status:string!=DONE,ERROR,CANCELED,RUNNING created_at:string!';
const agy: Record<string, Shape> = {
  USER_INPUT: shape(LOG, `${STEP} content:string!`, 'step_index source media'),
  PLANNER_RESPONSE: shape(LOG, `${STEP} step_index:number! model:string! content:string thinking:string tool_calls:array`, 'source input_tokens cache_read_tokens output_tokens response_id'),
  GENERIC: shape(LOG, `${STEP} content:string! error:string exit_code:number`, 'step_index source media', { exit_code: 'run_command', media: 'generate_image' }), // media: also read_file, but only of a picture
  SYSTEM_MESSAGE: shape(`${LOG}, gemini-agents.ts`, `${STEP} content:string!`, 'step_index source'),
  call: shape(LOG, 'name:string! args:object!', ''),
  'subagent file': shape('gemini-agents.ts', 'state:string! spawnStepIndex:number subagentDescriptor:object!', 'conversationId workspaceUris'),
  'subagent descriptor': shape('gemini-agents.ts', 'role:string!', 'typeName'),
};

export const AGY: Known = { shapes: new Map(Object.entries(agy)), kinds: new Set([...Object.keys(agy), ...AGY_LOG_LINES]) };
