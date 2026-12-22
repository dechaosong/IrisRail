// Read-only, paired desktop preflight. No upstream refresh, new grant or write.
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createSession } from "../src/desktop/session.mjs";

const { values } = parseArgs({ options: {
  until:{ type:"string" }, days:{ type:"string", default:"7" },
  "include-disabled":{ type:"boolean" }, compare:{ type:"boolean" }, json:{ type:"boolean" }
} });
const session = createSession({ widgetsOnly:true });
try {
  await session.restore();
  for (let i = 0; i < 60 && session.status().connection === "connecting"; i++) await wait(100);
  const { environmentId, localUsageRevision, connection } = session.status();
  if (connection !== "connected" || !localUsageRevision) throw Error("not_paired");
  const { localUsage } = await session.view({ environmentId, detailOnly:true, localUsage:true,
    revision:localUsageRevision, usageOptions:{ lastDay:values.until, days:Number(values.days),
      includeDisabled:!!values["include-disabled"], compare:!!values.compare } });
  const { revision, ...data } = localUsage;
  if (values.json) console.log(JSON.stringify(data));
  else {
    console.table(data.days.map(({ day, records, input, output, conflicts }) => ({ day, records, input, output, tokens:input + output, conflicts })));
    console.table(data.rows.map(({ provider, model, records, input, output, inferred }) => ({ provider, model, records, tokens:input + output, inferred })));
    console.log("Token", data.days.reduce((n, d) => n + d.input + d.output, 0), data.timeZone,
      { providers:data.providers, excluded:data.excluded, issues:data.issues, includeDisabled:data.includeDisabled });
    if (values.compare) console.log({ magpie:data.magpie, kaboo:data.kaboo?.days });
  }
  if (data.partial) process.exitCode = 2;
} catch (error) {
  console.error(error.message === "not_paired" ? "请先完成 IrisRail 本机配对。" : "未能读取本机用量，请核对时间范围、连接及授权。");
  process.exitCode = 1;
} finally { await session.close(); }
