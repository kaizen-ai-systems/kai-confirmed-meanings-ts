// Teach Kai what the numeric status codes in your own orders table mean.
import * as crypto from "node:crypto";
import { createClient, isAkumaCheckDataCompatible, KaizenError } from "@kaizen-ai-systems/sdk";

async function main() {
  const { KAIZEN_API_KEY: apiKey, KAIZEN_SOURCE_ID: sourceId } = process.env;
  if (!apiKey || !sourceId) throw new Error("Set KAIZEN_API_KEY and KAIZEN_SOURCE_ID.");
  const { akuma } = createClient({ apiKey, baseUrl: process.env.KAIZEN_API_BASE_URL });
  const dialect = process.env.KAIZEN_DIALECT ?? "postgres";
  if (dialect !== "postgres" && dialect !== "mysql") throw new Error("Use postgres or mysql.");
  const sourceSchema = process.env.KAIZEN_SCHEMA ?? (dialect === "postgres" ? "public" : "");
  if (!sourceSchema) throw new Error("Set KAIZEN_SCHEMA to your MySQL database name.");
  const column = { sourceSchema, sourceTable: "orders", sourceColumn: "status" };

  // Inspect the observed codes before proposing labels.
  const suggested = await akuma.suggestConfirmedDecodes(sourceId, column);
  if (suggested.mode !== "codes") {
    console.log("Expected the observed codes for one column. Nothing checked.");
    return;
  }
  if (suggested.status === "refused") {
    console.log("Could not inspect codes.", suggested.refusalReason);
    return;
  }
  console.log("Observed codes", suggested.codes);
  const check = await akuma.checkConfirmedDecode(sourceId, {
    ...column,
    kind: "inline_dictionary",
    codeToMeaning: { "1": "Pending", "2": "Paid", "3": "Refunded" },
  });
  if (!isAkumaCheckDataCompatible(check)) {
    console.log("Nothing confirmed.", check.verdict, check.checks);
    return;
  }

  // A data match cannot prove business meaning. Review before opting in.
  console.log("Preview", check.preview.codeToMeaning);
  console.log("Warnings", check.warnings);
  if (process.env.CONFIRM_DECODE !== "true") {
    console.log("Preview only. This query uses existing confirmations.");
  } else if (suggested.alreadyConfirmed || check.expectedActiveVersion > 0) {
    // Confirming again would replace the meaning queries already use.
    console.log("An active confirmed meaning already exists. This starter example will not overwrite it.");
  } else {
    const { confirmedDecode } = await akuma.confirmConfirmedDecode(sourceId, {
      verificationId: check.verificationId,
      expectedActiveVersion: check.expectedActiveVersion,
      idempotencyKey: crypto.randomUUID(), // reuse for retries of this exact request
    });
    console.log("Confirmed version", confirmedDecode.version);
  }

  const reply = await akuma.queryInteractive({
    sourceId, dialect, mode: "sql-and-results", prompt: "How many orders are Paid?",
  });
  console.log("Drifted meanings", reply.driftedSemantics ?? []);
  switch (reply.status) {
    case "completed":
      console.log("Confirmed meanings used", reply.confirmedSemantics ?? []);
      console.table(reply.result?.rows ?? []);
      break;
    case "abstained":
      console.log("Kai could not prove an answer.");
      break;
    case "needs_clarification":
      console.log(reply.clarification?.question, reply.clarification?.options);
      break;
    case "rejected":
      console.log("Kai rejected the question.");
      break;
    default:
      console.log("Unknown status. No answer shown.");
  }
}

main().catch((error) => {
  process.exitCode = 1;
  if (error instanceof KaizenError && [403, 404].includes(error.status ?? 0)) {
    console.error("Check source ownership and whether confirmed meanings are enabled.", error.status);
  } else if (error instanceof KaizenError && error.status === 409) {
    console.error("Review the mapping again before confirming.", error.data?.code);
  } else {
    console.error(error.message);
  }
});
