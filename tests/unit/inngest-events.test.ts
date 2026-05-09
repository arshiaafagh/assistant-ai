import { describe, expect, it } from "vitest";
import {
  scheduleFireDataSchema,
  subagentDispatchDataSchema,
  taskCancelDataSchema,
  taskCreatedDataSchema,
  taskResumeDataSchema,
} from "@/lib/inngest/events";

describe("Inngest event schemas — round-trip", () => {
  it("task.created payload round-trips", () => {
    const input = {
      taskId: "00000000-0000-0000-0000-000000000001",
      userId: "00000000-0000-0000-0000-000000000002",
    };
    expect(taskCreatedDataSchema.parse(input)).toEqual(input);
  });

  it("task.created rejects missing userId", () => {
    expect(() =>
      taskCreatedDataSchema.parse({
        taskId: "00000000-0000-0000-0000-000000000001",
      })
    ).toThrow();
  });

  it("task.cancel payload round-trips", () => {
    const input = { taskId: "00000000-0000-0000-0000-000000000001" };
    expect(taskCancelDataSchema.parse(input)).toEqual(input);
  });

  it("task.resume payload round-trips — approved:true", () => {
    const input = {
      taskId: "00000000-0000-0000-0000-000000000001",
      approved: true,
    };
    expect(taskResumeDataSchema.parse(input)).toEqual(input);
  });

  it("task.resume payload round-trips — approved:false", () => {
    const input = {
      taskId: "00000000-0000-0000-0000-000000000001",
      approved: false,
    };
    expect(taskResumeDataSchema.parse(input)).toEqual(input);
  });

  it("task.resume rejects non-boolean approved", () => {
    expect(() =>
      taskResumeDataSchema.parse({
        taskId: "00000000-0000-0000-0000-000000000001",
        approved: "yes",
      })
    ).toThrow();
  });

  it("schedule.fire payload round-trips", () => {
    const input = { scheduleId: "00000000-0000-0000-0000-000000000003" };
    expect(scheduleFireDataSchema.parse(input)).toEqual(input);
  });

  it("subagent.dispatch payload round-trips", () => {
    const input = {
      taskId: "00000000-0000-0000-0000-000000000001",
      nodeId: "node-abc",
    };
    expect(subagentDispatchDataSchema.parse(input)).toEqual(input);
  });

  it("all schemas reject non-UUID taskId", () => {
    const schemas = [
      taskCreatedDataSchema,
      taskCancelDataSchema,
      taskResumeDataSchema,
    ];
    for (const schema of schemas) {
      expect(() =>
        schema.parse({
          taskId: "not-a-uuid",
          userId: "also-not",
          approved: true,
        })
      ).toThrow();
    }
  });
});
