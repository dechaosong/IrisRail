import { isRunning } from "./native-actions.mjs";
import { subscriptionView } from "./metrics.mjs";
import { quotaFreshUntil } from "./quota-cache.mjs";

const collaborationMarker = "【Iris 协作】";
export function hasCollaborationMarker(text) {
  return text.includes(collaborationMarker) || text.includes("【IrisRail 协作】");
}

export function projectPlan(plan) {
  return { roles: plan.roles.map(({ role, model }) => ({ role: role.trim(), model })),
    ...(plan.discussion !== undefined && { discussion: plan.discussion }),
    verify: plan.verify, reviewer: plan.reviewer };
}

export function validPlan(value) {
  return typeof value?.verify === "boolean" && typeof value.reviewer === "string" && Array.isArray(value.roles) &&
    [undefined, 0, 1, 2].includes(value.discussion) &&
    value.roles.every(row => typeof row?.role === "string" && typeof row.model === "string");
}

// Saved plans from earlier versions use [instanceId, slug]. The optional
// third element stores only choices explicitly made for that assignment.
export function modelChoice(key, models) {
  if (!key) return null;
  let tuple;
  try { tuple = JSON.parse(key); } catch { return null; }
  if (!Array.isArray(tuple) || ![2, 3].includes(tuple.length)) return null;
  const [instanceId, slug, options = {}] = tuple;
  const id = JSON.stringify([instanceId, slug]), model = models.get(id);
  if (!model || !options || typeof options !== "object" || Array.isArray(options)) return null;
  if (Object.entries(options).some(([k, value]) => !model.options.some(o => o.id === k && o.values.includes(value)))) return null;
  return { id, model, options };
}

export function collaborationModels(frame, now = Date.now()) {
  const models = new Map(), prefs = frame?.config?.modelPreferences;
  const ranks = new Map(prefs?.favorites?.map((key, i) => [key, i])), byBrand = new Map();
  for (const provider of frame?.config?.providers ?? []) {
    const { instanceId, displayName, driver } = provider;
    const order = prefs?.providers?.[instanceId];
    const hidden = new Set(order?.hidden), sequence = new Map(order?.order?.map((id, i) => [id, i]));
    const rows = (provider.models ?? []).filter(row => !hidden.has(row.slug));
    if (sequence.size) rows.sort((a, b) => (sequence.get(a.slug) ?? Infinity) - (sequence.get(b.slug) ?? Infinity));
    const brand = ["claudeAgent", "claude-code"].includes(driver) ? "claude" : driver === "antigravity-acp" ? "antigravity" : driver;
    if (provider.enabled !== false && rows.length) {
      if (!byBrand.has(brand)) byBrand.set(brand, new Map());
      byBrand.get(brand).set(instanceId, (displayName || instanceId).replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase());
    }
    for (const { slug, name, options = [] } of rows) {
      const selection = { instanceId, model: slug };
      const { account, windows, status } = subscriptionView(frame, selection);
      const fresh = account && !account.stale && !account.refreshFailed && quotaFreshUntil(account) > now;
      const empty = fresh && windows.some(w => !w.supplemental && w.remainingPercent === 0 && Date.parse(w.resetsAt) > now);
      const reason = status === "disabled" ? "已停用" : ["unauthenticated", "interactionRequired"].includes(status) ?
        "需要登录" : empty ? "额度已用完" : "";
      const key = JSON.stringify([instanceId, slug]);
      models.set(key, { ...selection, name, brand, options, provider: displayName || instanceId, reason, favorite: ranks.get(key) });
    }
  }
  // Use the menu's stable account order when display names share the same initials.
  for (const accounts of byBrand.values()) {
    if (accounts.size < 2) { accounts.clear(); continue; }
    const names = [...accounts.values()];
    [...accounts.keys()].sort((a, b) => a.localeCompare(b)).forEach((id, i) => {
      const name = accounts.get(id);
      if (!name || names.indexOf(name) !== names.lastIndexOf(name)) accounts.set(id, String(i + 1));
    });
  }
  for (const model of models.values()) model.badge = byBrand.get(model.brand)?.get(model.instanceId);
  return models;
}

export function resumeBlock(parent, child) {
  if (!child || child.deletedAt || child.archivedAt) return "会话不可用";
  if (!parent?.projectId || parent.projectId !== child.projectId || child.id === parent.id) return "不属于当前项目";
  if (child.pendingRuntimeRequest || child.needsUserAction) return "待处理";
  if (isRunning(child)) return "正在工作";
  if (child.readOnly || child.creationSource === "provider" || ["workflow_step", "side_chat"].includes(child.relationshipToParent)) return "只读";
  if (child.runtimeMode !== parent.runtimeMode || !parent.runtimeMode) return "权限未匹配";
  if ((child.worktreePath ?? null) !== (parent.worktreePath ?? null)) return "工作目录不同";
  return "";
}

// Only a user-visible draft. T3 retains control of sending, approvals and all actual executions.
export function collaborationDraft(plan, environmentId, models) {
  const target = key => {
    if (!key) return "自动选人";
    const choice = modelChoice(key, models);
    if (!choice || choice.model.reason) throw new Error(choice?.model.reason || "指定模型不可用，请重新选择");
    const options = Object.entries(choice.options).map(([name, value]) => name + "=" + value);
    return `${choice.model.model}（${[choice.model.instanceId, ...options].join("，")}）`;
  };
  const thread = id => `t3-thread://v2/${environmentId}/${id}`;
  const assignments = plan.roles.map(({ role, model, resume }) =>
    `${role.trim()}交给${resume ? "原会话继续 " + thread(resume) : model ? target(model) + " 新开子会话" : "你选的新成员"}`);
  const check = plan.verify ? `另开${plan.reviewer ? target(plan.reviewer) + " 的" : ""}独立会话只读验证` : "由你自行核验";
  // A discussion is an instruction in the editable draft, never a dispatch.
  const team = plan.automatic || !plan.roles.length || plan.roles.filter(row => !row.resume).length >= 2;
  const discuss = team && [1, 2].includes(plan.discussion);
  return [collaborationMarker + "请你分工、协调并最终验收。按需委派子 Agent 并行工作，多人写代码时分开工作目录",
    ...assignments, plan.reference && "仅供参考，不向该会话派工 " + thread(plan.reference),
    plan.roles.some(row => row.resume) && "续用前核对会话空闲、权限和工作目录，不能确认就暂停该项",
    (plan.reviewer && plan.verify || plan.roles.some(row => row.model)) && "指定模型不可用时请勿替换",
    discuss ? `有分歧时，负责人核对本轮两名新成员的会话和权限，指定先提问者，告知双方彼此的会话、讨论范围和剩余轮数。双方用 T3 的 t3_thread_send 直接讨论，不另派人，不联系引用、续用会话或独立验证者。全组最多 ${plan.discussion} 轮，每轮一问一答，未解决可继续，达成一致即停。直发不可用才请负责人转交，达到上限仍有分歧交负责人裁决` :
      "成员意见由负责人转交，不互发消息",
    "负责人转交意见时以【负责人转交】开头并标明原作者",
    check + "，未通过就交回原作者修改并复验。核对交付版本和证据后统一答复，列出缺口，不扩大授权",
    "按职责给子会话命名。派工时请成员在讨论消息和最终回执逐项各写一行「【协作｜事项｜版本｜动作】结论或改动及依据」。动作选提交、质疑、回应、退回、修订、撤回或复验通过。质疑和回应沿用原事项及被评版本，写明采纳与否及理由。修订用新版本，说明从什么改成什么。负责人在最终答复用同一格式标明验收通过或待确认"]
    .filter(Boolean).join("。") + "。";
}

function ownItem(item, id) {
  return item && (!item.threadId || item.threadId === id);
}

// A completion can wake the parent in another run. Follow only an explicit edge,
// never a title, a timestamp or the latest result in a reused child thread.
export function collaborationRounds(projection) {
  const id = projection.thread.id;
  const messages = projection.messages ?? [];
  const wake = new Map(), requested = new Set();
  for (const message of messages) {
    if (!ownItem(message, id) || !message.runId) continue;
    const completion = message.delegatedCompletion;
    if (completion?.parentRunId && completion.parentRunId !== message.runId && completion.taskIds?.length) {
      wake.set(message.runId, completion.parentRunId);
    } else if (message.role === "user" && !completion && typeof message.text === "string" && hasCollaborationMarker(message.text)) requested.add(message.runId);
  }
  if (!requested.size && !projection.subagents?.length) return [];
  function root(runId) {
    if (!wake.has(runId)) return runId;
    const visited = new Set();
    while (wake.has(runId)) {
      if (visited.has(runId)) return null;
      visited.add(runId);
      runId = wake.get(runId);
    }
    return runId;
  }
  const rounds = new Map();
  function get(runId) {
    const key = root(runId);
    if (!key) return;
    if (!rounds.has(key)) rounds.set(key, { id: key, requested: requested.has(key), runIds: [key], tasks: [], requests: [] });
    return rounds.get(key);
  }
  for (const runId of requested) get(runId);
  const seen = new Set();
  for (const task of projection.subagents ?? []) {
    if (!ownItem(task, id) || !task.id || !task.runId || seen.has(task.id)) continue;
    seen.add(task.id);
    const result = typeof task.result === "string" ? task.result : "";
    const item = { id: task.id, runId: task.runId, childId: task.childThreadId, origin: task.origin, title: task.title,
      provider: task.providerInstanceId, model: task.executedModel || task.modelSelection?.model || task.model,
      status: task.status, startedAt: task.startedAt, completedAt: task.completedAt,
      hasResult: !!result.trim(), omitted: !!task.resultOmitted };
    get(task.runId)?.tasks.push(item);
  }
  if (!rounds.size) return [];
  for (const runId of wake.keys()) {
    const round = rounds.get(root(runId));
    if (round) round.runIds.push(runId);
  }
  const runs = new Map((projection.runs ?? []).filter(r => ownItem(r, id) && r.id).map(r => [r.id, r]));
  const phases = new Map();
  for (const row of projection.visibleTurnItems ?? []) {
    if (row.visibility === "inherited" || row.sourceThreadId && row.sourceThreadId !== id) continue;
    const item = row.item;
    if (item?.type === "assistant_message" && item.phase) phases.set(item.messageId, item.phase);
  }
  for (const message of messages) {
    if (!ownItem(message, id) || !message.runId || phases.get(message.id) === "commentary") continue;
    if (message.role !== "assistant" || message.streaming || !message.id) continue;
    const round = rounds.get(root(message.runId));
    if (!round || !runs.get(message.runId)?.completedAt) continue;
    const ordinal = runs.get(message.runId).ordinal ?? 0;
    if (ordinal >= (round.ordinal ?? 0)) { round.messageId = message.id; round.ordinal = ordinal; }
  }
  for (const req of projection.runtimeRequests ?? []) {
    if (ownItem(req, id) && req.status === "pending" && req.id && req.runId) {
      rounds.get(root(req.runId))?.requests.push({ id: req.id, kind: req.kind });
    }
  }
  return [...rounds.values()];
}

export function collaborationRequests(round, parent, threads, environmentId) {
  const requests = new Map();
  function add(thread, request) {
    if (!request?.id) return;
    const key = JSON.stringify([thread.id, request.id]);
    requests.set(key, { threadId: thread.id, id: request.id, kind: request.kind });
  }
  for (const req of round.requests) add(parent, req);
  add(parent, parent.pendingRuntimeRequest);
  for (const task of round.tasks) {
    if (!task.childId || ["completed", "failed", "cancelled", "interrupted"].includes(task.status)) continue;
    const thread = threads.get(`${environmentId}:${task.childId}`);
    if (thread) add(thread, thread.pendingRuntimeRequest);
  }
  return [...requests.values()];
}
