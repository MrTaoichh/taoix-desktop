'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { streamResponses, streamChat } = require('./provider.cjs');
const { toolsForPermission, executeTool } = require('./tools.cjs');
const { deriveTitle, DEFAULT_THREAD_TITLE } = require('./store.cjs');

function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
}

function permissionFor(thread, settings) {
  return thread.permission || settings.defaultPermission || 'ask';
}

function modelFor(thread, settings) {
  return thread.model || settings.api.model || 'gpt-6.2-sol';
}

function effortFor(thread, settings) {
  return thread.reasoningEffort ?? settings.api.reasoningEffort ?? 'medium';
}

function wireFor(thread, settings) {
  return thread.wireApi || settings.api.wireApi || 'responses';
}

function shouldFallbackResponses(error) {
  if (isAbortError(error)) return false;
  const status = Number(error?.status || 0);
  if ([400, 404, 405, 406, 415, 422].includes(status)) return true;
  const text = String(error?.message || '');
  return /unsupported|not support|unknown (?:field|parameter)|bad request|invalid_request/i.test(text);
}

/**
 * Many OpenAI-compatible relays implement only a small subset of the
 * Responses API. When we have to retry a thread over Chat Completions, build
 * a plain user/assistant transcript from the messages we already have so the
 * new route still receives the conversation context.
 */
function rebuildChatHistoryFromMessages(thread) {
  const history = [];
  for (const message of thread.messages || []) {
    if (!message?.content || !String(message.content).trim()) continue;
    if (message.role === 'user') {
      history.push({ role: 'user', content: String(message.content) });
    } else if (message.role === 'assistant') {
      history.push({ role: 'assistant', content: String(message.content) });
    }
  }
  thread.chatHistory = history;
  return history;
}

/**
 * Appends the user's message to the UI transcript and both provider histories.
 * The caller then calls runAgentTurn().
 */
function beginUserTurn(thread, text, now = Date.now()) {
  const message = {
    id: makeId('msg'),
    role: 'user',
    content: String(text),
    createdAt: now,
  };
  thread.messages.push(message);
  if (!thread.title || thread.title === DEFAULT_THREAD_TITLE) {
    thread.title = deriveTitle(text);
  }
  thread.apiHistory = thread.apiHistory || [];
  thread.chatHistory = thread.chatHistory || [];
  thread.apiHistory.push({
    role: 'user',
    content: [{ type: 'input_text', text: String(text) }],
  });
  thread.chatHistory.push({ role: 'user', content: String(text) });
  thread.updatedAt = now;
  return message;
}

function readProjectInstructions(cwd) {
  try {
    const instructionFile = path.join(cwd, 'AGENTS.md');
    const text = fs.readFileSync(instructionFile, 'utf8').trim();
    return text ? text.slice(0, 12000) : '';
  } catch {
    return '';
  }
}

function buildSystemPrompt({ cwd, permission, settings, model, effort }) {
  const instructions = readProjectInstructions(cwd);
  const shell = process.platform === 'win32' ? 'PowerShell on Windows' : 'a POSIX shell';
  const permissionLine =
    permission === 'readonly'
      ? 'Read only: you may read and search files, but you cannot write files or run commands.'
      : permission === 'auto'
        ? 'Full access: file writes and commands run immediately without user approval.'
        : 'Ask before edits: file writes and commands are shown to the user for approval before they run. The tool call will wait for the answer.';
  const custom = String(settings.customInstructions || '').trim();
  return `You are Taoix, a coding agent inside the Taoix Desktop app. You and the user share a workspace, and your job is to collaborate with them until their intended goal is completely handled.

# Working rules

- Use the provided tools to inspect the real workspace instead of guessing. Read a file before editing it, preserve unrelated content, and keep changes focused.
- \`write_file\` replaces the complete file. \`run_command\` runs in the workspace root using ${shell}. Prefer non-interactive commands.
- If a task takes several steps, call \`update_plan\` early with a short checklist and keep the statuses current.
- Verify your work where practical (tests, builds, or re-reading the result). Do not claim a command passed unless its output shows it.
- Continue until the task is genuinely complete. Ask the user only when a decision truly belongs to them.
- Permission mode for this thread: ${permissionLine}
- If a tool result says the user denied an action, respect it and do not retry the same action without reason.
- Stay inside the workspace for file operations. Network access is provided by the environment, not by a separate tool.
- Do not expose private chain-of-thought. Keep the visible answer concise and useful.
- Respond in the user's language unless they ask for another one. Use Markdown for structured answers and fenced code blocks for code.
- When finished, summarize what changed and how it was verified. Reference real file paths.

# Environment

- Workspace root: ${cwd}
- Platform: ${process.platform} (${os.release()})
- Shell: ${shell}
- Current date: ${new Date().toLocaleDateString('en-CA')}
- Active model: ${model}${effort && effort !== 'none' ? ` (reasoning effort: ${effort})` : ''}
${custom ? `\n# User instructions\n\n${custom}\n` : ''}${instructions ? `\n# Project instructions from AGENTS.md\n\n${instructions}\n` : ''}`;
}

function parseToolArguments(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object.');
  }
  return parsed;
}

function compactOutput(value, max = 24000) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, max - 200)}\n… [${text.length - max + 200} characters truncated]`;
}

function applyPlan(message, args) {
  const steps = Array.isArray(args.steps) ? args.steps : [];
  if (!steps.length) throw new Error('update_plan needs a non-empty steps array.');
  const validStatuses = new Set(['pending', 'in_progress', 'completed']);
  const normalized = steps.slice(0, 12).map((item) => ({
    step: String(item.step || item.title || '').trim().slice(0, 240),
    status: validStatuses.has(item.status) ? item.status : 'pending',
  })).filter((item) => item.step);
  if (!normalized.length) throw new Error('update_plan needs at least one step with text.');
  message.plan = {
    explanation: String(args.explanation || '').slice(0, 500),
    steps: normalized,
    updatedAt: Date.now(),
  };
  return 'Plan updated.';
}

function retryableError(error) {
  return String(error?.message || error || 'Unknown error').slice(0, 2000);
}

/**
 * Runs one agent turn. The caller has already appended the user's message with
 * beginUserTurn(). `emit` receives high-level UI events; `requestApproval`
 * returns a Promise<{approved:boolean}>.
 */
async function runAgentTurn({
  thread,
  settings,
  emit = () => {},
  requestApproval = async () => ({ approved: true }),
  signal,
}) {
  const api = settings.api || {};
  const model = modelFor(thread, settings);
  const effort = effortFor(thread, settings);
  const permission = permissionFor(thread, settings);
  let wireApi = wireFor(thread, settings);
  const cwd = thread.projectPath || os.homedir();
  const tools = toolsForPermission(permission);
  const instructions = buildSystemPrompt({ cwd, permission, settings, model, effort });
  const abortSignal = signal || new AbortController().signal;

  thread.status = 'running';
  thread.updatedAt = Date.now();
  const assistantMessage = {
    id: makeId('msg'),
    role: 'assistant',
    content: '',
    reasoning: '',
    activities: [],
    plan: null,
    createdAt: Date.now(),
    status: 'running',
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  };
  thread.messages.push(assistantMessage);
  if (!thread.usage) thread.usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const emitThread = () => emit({ type: 'thread:update', thread });

  emit({ type: 'turn-start', threadId: thread.id, messageId: assistantMessage.id });
  emitThread();

  let stepCount = 0;
  try {
    while (true) {
      stepCount += 1;
      if (stepCount > 24) throw new Error('Stopped after 24 model steps to avoid a runaway loop.');
      if (abortSignal.aborted) {
        const abortError = new Error('Aborted');
        abortError.name = 'AbortError';
        throw abortError;
      }

      const contentLenBefore = assistantMessage.content.length;
      const reasoningLenBefore = assistantMessage.reasoning.length;
      let stepText = '';
      let stepReasoning = '';
      let textStarted = false;
      let reasoningStarted = false;

      const appendSeparator = (field, prefixLength) => {
        if (prefixLength > 0) {
          const previous = assistantMessage[field];
          if (previous && !previous.endsWith('\n')) {
            assistantMessage[field] += '\n\n';
            return '\n\n';
          }
        }
        return '';
      };

      const onTextDelta = (delta) => {
        if (!delta) return;
        let addition = delta;
        if (!textStarted) {
          textStarted = true;
          addition = appendSeparator('content', contentLenBefore) + delta;
        }
        stepText += delta;
        assistantMessage.content += addition;
        emit({
          type: 'thread:delta',
          threadId: thread.id,
          messageId: assistantMessage.id,
          field: 'content',
          delta: addition,
        });
      };
      const onReasoningDelta = (delta) => {
        if (!delta) return;
        let addition = delta;
        if (!reasoningStarted) {
          reasoningStarted = true;
          addition = appendSeparator('reasoning', reasoningLenBefore) + delta;
        }
        stepReasoning += delta;
        assistantMessage.reasoning += addition;
        emit({
          type: 'thread:delta',
          threadId: thread.id,
          messageId: assistantMessage.id,
          field: 'reasoning',
          delta: addition,
        });
      };

      let response;
      if (wireApi === 'chat') {
        response = await streamChat({
          baseUrl: api.baseUrl,
          apiKey: api.apiKey,
          model,
          messages: [
            { role: 'system', content: instructions },
            ...(thread.chatHistory || []),
          ],
          tools,
          reasoningEffort: effort,
          signal: abortSignal,
          onTextDelta,
          onReasoningDelta,
        });
      } else {
        try {
          response = await streamResponses({
            baseUrl: api.baseUrl,
            apiKey: api.apiKey,
            model,
            instructions,
            input: thread.apiHistory || [],
            tools,
            reasoningEffort: effort,
            verbosity: api.verbosity,
            signal: abortSignal,
            onTextDelta,
            onReasoningDelta,
          });
        } catch (error) {
          if (!shouldFallbackResponses(error) || api.autoFallback === false) throw error;
          // Some relays expose /responses only for minimal requests and
          // reject tools/reasoning/text/store/include with a bare 400. The
          // same account/model usually works on /chat/completions.
          wireApi = 'chat';
          thread.wireApi = 'chat';
          rebuildChatHistoryFromMessages(thread);
          assistantMessage.notice =
            '该服务的 Responses 接口不支持 Taoix 的工具/推理字段，已自动切换到 Chat Completions。';
          emit({
            type: 'wire-fallback',
            threadId: thread.id,
            messageId: assistantMessage.id,
            from: 'responses',
            to: 'chat',
            reason: retryableError(error),
          });
          emitThread();
          response = await streamChat({
            baseUrl: api.baseUrl,
            apiKey: api.apiKey,
            model,
            messages: [
              { role: 'system', content: instructions },
              ...(thread.chatHistory || []),
            ],
            tools,
            reasoningEffort: effort,
            signal: abortSignal,
            onTextDelta,
            onReasoningDelta,
          });
        }
      }

      if (abortSignal.aborted) {
        const abortError = new Error('Aborted');
        abortError.name = 'AbortError';
        throw abortError;
      }

      // Reconcile streamed text with the authoritative final response so a
      // provider that skips deltas still produces a readable transcript.
      const finalText = wireApi === 'chat' ? response.content || '' : response.text || '';
      const finalReasoning = wireApi === 'chat' ? response.reasoning || '' : response.reasoning || '';
      let reconciled = false;
      if (finalText && finalText !== stepText) {
        const prefix =
          contentLenBefore > 0 && assistantMessage.content.slice(0, contentLenBefore).length > 0
            ? (assistantMessage.content.slice(0, contentLenBefore).endsWith('\n') ? '' : '\n\n')
            : '';
        assistantMessage.content = assistantMessage.content.slice(0, contentLenBefore) + prefix + finalText;
        reconciled = true;
      } else if (finalText && !stepText) {
        reconciled = true;
      }
      if (finalReasoning && finalReasoning !== stepReasoning) {
        const prefix =
          reasoningLenBefore > 0 &&
          assistantMessage.reasoning.slice(0, reasoningLenBefore).endsWith('\n')
            ? ''
            : reasoningLenBefore > 0
              ? '\n\n'
              : '';
        assistantMessage.reasoning =
          assistantMessage.reasoning.slice(0, reasoningLenBefore) + prefix + finalReasoning;
        reconciled = true;
      }

      if (response.usage) {
        assistantMessage.usage.inputTokens += response.usage.inputTokens || 0;
        assistantMessage.usage.outputTokens += response.usage.outputTokens || 0;
        assistantMessage.usage.totalTokens += response.usage.totalTokens || 0;
        thread.usage.inputTokens += response.usage.inputTokens || 0;
        thread.usage.outputTokens += response.usage.outputTokens || 0;
        thread.usage.totalTokens += response.usage.totalTokens || 0;
      }

      let calls;
      if (wireApi === 'chat') {
        calls = (response.toolCalls || []).map((call) => ({
          callId: call.id,
          name: call.function?.name,
          arguments: call.function?.arguments || '{}',
        }));
        thread.chatHistory.push({
          role: 'assistant',
          content: response.content || null,
          ...(calls.length
            ? { tool_calls: response.toolCalls }
            : {}),
        });
      } else {
        thread.apiHistory.push(...(response.output || []));
        calls = (response.output || [])
          .filter((item) => item.type === 'function_call')
          .map((item) => ({
            callId: item.call_id || item.id,
            name: item.name,
            arguments: item.arguments || '{}',
          }));
      }

      if (reconciled) emitThread();

      if (!calls.length) break;

      for (const call of calls) {
        if (abortSignal.aborted) {
          const abortError = new Error('Aborted');
          abortError.name = 'AbortError';
          throw abortError;
        }
        let args = {};
        let argsError = null;
        try {
          args = parseToolArguments(call.arguments);
        } catch (error) {
          argsError = `Invalid JSON arguments: ${retryableError(error)}`;
        }
        const activity = {
          id: call.callId,
          callId: call.callId,
          type: call.name,
          args,
          status: 'pending',
          output: '',
          startedAt: Date.now(),
          finishedAt: null,
          durationMs: null,
          info: null,
        };

        let functionOutput = '';
        if (argsError) {
          activity.status = 'error';
          activity.output = argsError;
          activity.finishedAt = Date.now();
          functionOutput = `Error: ${argsError}`;
          assistantMessage.activities.push(activity);
          emitThread();
        } else if (!tools.some((tool) => tool.name === call.name)) {
          activity.status = 'error';
          activity.output = `Tool "${call.name}" is not available in ${permission} mode.`;
          activity.finishedAt = Date.now();
          functionOutput = `Error: ${activity.output}`;
          assistantMessage.activities.push(activity);
          emitThread();
        } else if (call.name === 'update_plan') {
          try {
            functionOutput = applyPlan(assistantMessage, args);
          } catch (error) {
            assistantMessage.plan = assistantMessage.plan || null;
            functionOutput = `Error: ${retryableError(error)}`;
          }
          emitThread();
        } else {
          const needsApproval =
            permission === 'ask' && (call.name === 'run_command' || call.name === 'write_file');
          let denied = false;
          if (needsApproval) {
            activity.status = 'awaiting-approval';
            assistantMessage.activities.push(activity);
            emitThread();
            const decision = await requestApproval(
              {
                requestId: makeId('approval'),
                threadId: thread.id,
                messageId: assistantMessage.id,
                activityId: activity.id,
                tool: call.name,
                args,
              },
              abortSignal
            );
            if (!decision || !decision.approved) {
              denied = true;
              activity.status = 'denied';
              activity.output = 'The user denied this action.';
              activity.finishedAt = Date.now();
              functionOutput = activity.output;
              emitThread();
            }
          }
          if (!denied) {
            if (!needsApproval) {
              assistantMessage.activities.push(activity);
            }
            activity.status = 'running';
            activity.startedAt = Date.now();
            emitThread();
            try {
              const result = await executeTool(call.name, args, {
                cwd,
                signal: abortSignal,
              });
              activity.output = compactOutput(result.output);
              activity.info = result.info || null;
              activity.status =
                call.name === 'run_command' && result.info &&
                (result.info.exitCode !== 0 || result.info.timedOut)
                  ? 'error'
                  : 'done';
              activity.exitCode = result.info?.exitCode ?? null;
              activity.timedOut = Boolean(result.info?.timedOut);
              functionOutput = result.output;
              if (call.name === 'write_file' && result.info?.path) {
                const existing = (thread.changedFiles || []).find(
                  (entry) => entry.path === result.info.path
                );
                const record = {
                  path: result.info.path,
                  // Keep the original pre-thread snapshot when a file is
                  // written more than once so the workbench diff stays useful.
                  before: existing ? existing.before : result.info.before,
                  after: result.info.after,
                  created: existing ? existing.created : Boolean(result.info.created),
                  at: Date.now(),
                };
                thread.changedFiles = (thread.changedFiles || []).filter(
                  (entry) => entry.path !== record.path
                );
                thread.changedFiles.push(record);
              }
            } catch (error) {
              if (isAbortError(error)) throw error;
              activity.status = 'error';
              activity.output = retryableError(error);
              functionOutput = `Error: ${activity.output}`;
            } finally {
              activity.finishedAt = Date.now();
              activity.durationMs = activity.finishedAt - activity.startedAt;
              emitThread();
            }
          }
        }

        if (wireApi === 'chat') {
          thread.chatHistory.push({
            role: 'tool',
            tool_call_id: call.callId,
            content: functionOutput || '(no output)',
          });
        } else {
          thread.apiHistory.push({
            type: 'function_call_output',
            call_id: call.callId,
            output: compactOutput(functionOutput || '(no output)', 40000),
          });
        }
      }
    }

    assistantMessage.status = 'done';
  } catch (error) {
    if (isAbortError(error)) {
      assistantMessage.status = 'aborted';
    } else {
      assistantMessage.status = 'error';
      assistantMessage.error = retryableError(error);
    }
  } finally {
    thread.status = 'idle';
    thread.updatedAt = Date.now();
    emitThread();
    emit({
      type: 'turn-end',
      threadId: thread.id,
      messageId: assistantMessage.id,
      status: assistantMessage.status,
    });
  }
  return assistantMessage;
}

module.exports = {
  beginUserTurn,
  runAgentTurn,
  buildSystemPrompt,
  parseToolArguments,
  rebuildChatHistoryFromMessages,
  shouldFallbackResponses,
};
