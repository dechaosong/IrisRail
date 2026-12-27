// Synthetic v0.1.18 snapshots. Two workers have the same model. Four steering
// messages share existing runs and do not produce four more receipts.
export function collaborationFixture(parent = "main") {
  const time = step => new Date(Date.UTC(2026, 0, 3, 9, 0, step)).toISOString();
  const names = ["数据复算", "核查差异", "独立复验"];
  const messages = [], subagents = [], histories = new Map();
  const author = (issue, v, action, detail) => "【协作｜" + issue + "｜" + v + "｜" + action + "】" + detail;
  const scenarios = [
    [[0, 4, "复算两组数据", "分组统计已完成。"], [11, 14, "请补充样本数", "补充了各组的样本数。"]],
    [[1, 5, "核查汇总口径", author("时段差异", "v1", "提交", "汇总差异主要来自早间。")],
      [6, 9, "复核数据范围", author("时段差异", "v2", "修订", "增加了两个日期。")],
      [10, 18, "核对分母", author("时段差异", "v3", "修订", "撤回占比判断，改为报告逐小时结果。"), [13]],
      [23, 29, "写明例外", author("时段差异", "v4", "修订", "标注了样本不足的时段。")]],
    [[7, 12, "只读复核两份报告", author("时段差异", "v2", "退回", "汇总口径不一致，无法计算占比。")],
      [15, 22, "请对照原始数据", author("时段差异", "v3", "质疑", "样本不足的时段仍需单列。"), [17]],
      [24, 33, "复验修订版本", author("时段差异", "v4", "复验通过", "已对照分组明细复算。"), [25, 27]],
      [34, 36, "验证附件", "附表的各组数据一致。"], [37, 39, "确认交付版本", "核对完毕。"]]
  ];
  for (const [i, tasks] of scenarios.entries()) {
    const child = "member-" + i, runs = [], inbox = [];
    for (const [j, [start, end, text, result, extra = []]] of tasks.entries()) {
      const id = child + "-" + j, runId = "run-" + id, initial = "message-" + id;
      subagents.push({ id, threadId: parent, runId: "work", childThreadId: child, origin: "app_owned",
        modelSelection: { model: "requested" }, executedModel: i === 1 ? "Model B" : "Model A",
        title: names[i], status: "completed", result, startedAt: time(start), completedAt: time(end) });
      runs.push({ id: runId, ordinal: j + 1, threadId: child, status: "completed", userMessageId: initial, delegatedTaskId: id });
      const msg = { id: initial, threadId: child, runId, senderThreadId: parent, role: "user", text, createdAt: time(start) };
      inbox.push(msg, ...extra.map(n => ({ ...msg, id: "extra-" + n, text: "补充要求 " + n, createdAt: time(n) })));
    }
    histories.set(child, { projection: { thread: { id: child }, runs, messages: inbox } });
  }
  const lead = { id: "done", role: "assistant", runId: "work", threadId: parent,
    text: "已撤回无法核实的占比，各时段结果可独立复算。\n" + author("时段差异", "v4", "验收通过", "报告与原始明细一致。") };
  messages.push(lead);
  const detail = { projection: { thread: { id: parent }, subagents, messages,
    runs: [{ id: "work", threadId: parent, ordinal: 1, status: "completed", startedAt: time(0), completedAt: time(40) }],
    visibleTurnItems: [{ visibility: "local", sourceThreadId: parent, item: { type: "assistant_message", messageId: "done", phase: "final_answer" } }] } };
  histories.set(parent, detail);
  return { detail, histories };
}
